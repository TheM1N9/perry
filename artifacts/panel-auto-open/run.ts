/**
 * The chat panel opens its Browser tab when a running reply starts using Perry's browser (#769): the real dashboard
 * from the production build in headless Chrome, the fake Grok agent's BROWSE step (fake-agent.ts) calling Perry's
 * browser tool for real. See README.md and failure-cases.md.
 * Failure cases:
 * 1 the panel does not open (the run never lists "browser", or the dashboard never sees it while running)
 * 2 it opens but on another tab, or the Browser surface does not mount
 * 3 opening it takes focus from the composer the owner is typing in
 * 4 closing it during the same reply reopens it (it fights the owner)
 * 5 the next reply that uses the browser does not open it again
 * 6 a reply that never uses the browser opens it
 * 7 on a phone width it covers the chat as a sheet
 * 8 opening a chat whose old, finished reply used the browser opens it
 *   bun artifacts/panel-auto-open/run.ts <outDir>   (pnpm build first)
 */
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";

const OUT = resolve(process.argv[2] ?? join(REPO, "node_modules", ".cache", "panel-auto-open"));
mkdirSync(OUT, { recursive: true });
const world = mkdtempSync(join(tmpdir(), "panel-auto-open-world-"));
const [bin, acp, home] = ["bin", "acp", "home"].map((dir) => join(world, dir));
for (const dir of [bin, acp, home, join(home, ".codex"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
writeFileSync(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
chmodSync(join(bin, "grok"), 0o755);
writeFileSync(join(acp, "grok-signed-in"), "yes");
// Perry's own browser, which the server starts for the agent's step: the Chrome found here, through a wrapper without
// Chrome's sandbox on GitHub's Linux runners, whose user namespaces block it (as artifacts/browser.ts does).
const chrome = process.env.PERRY_BROWSER_PATH || (await import("../../convex/lib/browser")).findBrowser();
if (!chrome) throw new Error("No Chrome, Edge or Chromium found. Install one, or set PERRY_BROWSER_PATH.");
let perryChrome = chrome;
if (process.platform === "linux" && process.env.GITHUB_ACTIONS === "true") {
  perryChrome = join(world, "chrome-no-sandbox");
  writeFileSync(perryChrome, `#!/bin/sh\nexec "${chrome}" --no-sandbox --disable-dev-shm-usage "$@"\n`, { mode: 0o755 });
}

const app = await perry({
  name: "browser-auto-open", outDir: OUT, engine: "grok", host: "127.0.0.1",
  runnerEnv: () => ({
    PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: home, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
    FAKE_ACP_HOME: acp, PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, PERRY_NPM_REGISTRY: "http://127.0.0.1:9", NO_COLOR: "1",
  }),
  env: { PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "", PERRY_BROWSER_PATH: perryChrome },
});
const { BASE, KEY, check, until } = app;
const call = app.call as <T = unknown>(path: string, args?: Record<string, unknown>) => Promise<T>;
const step = async (name: string, run: () => Promise<unknown>) => {
  try { check(name, true, await run()); } catch (error) { check(name, false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1500)); }
};
try {
  app.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
  app.start("runner");
  await until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "the runner", 120);
  await call("installation:setDefaultAccess", { access: "full" });
  await call("dashboard:skipOnboarding", { key: KEY });
  const id = await call<string>("dashboard:createChat", { key: KEY });
  await app.exchange(id, "hello first");
  const browser = await app.openBrowser();
  const js = <T = unknown>(expression: string) => browser.evaluate(expression) as Promise<T>;
  const size = (width: number, height: number, mobile = false) => browser.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  const shot = async (name: string) => writeFileSync(join(OUT, name), Buffer.from(((await browser.send("Page.captureScreenshot", { format: "png" })) as { data: string }).data, "base64"));
  const panel = () => js<{ open: boolean; browser: boolean; mode: string | null; focus: string }>(`({ open: Boolean(document.querySelector('#chat-panel[data-open], [data-panel-mode="overlay"], [data-panel-mode="sheet"]')), browser: Boolean(document.querySelector('[aria-label="Live browser"]')), mode: document.querySelector('[data-chat-panel]')?.getAttribute('data-panel-mode') ?? null, focus: (document.activeElement?.closest('#composer') ? 'composer ' : '') + document.activeElement?.tagName + (document.activeElement?.getAttribute('aria-label') ? ':' + document.activeElement.getAttribute('aria-label') : '') })`);
  const focusComposer = () => js(`(() => { const box = document.querySelector('#composer'); box.focus(); return document.activeElement === box; })()`);
  const running = async () => (await app.getChat(id)).isRunning;
  const send = (text: string) => call("dashboard:sendChat", { key: KEY, id, text });
  await size(1600, 900);
  await browser.send("Page.navigate", { url: `${BASE}/chat/${id}` });
  await until(() => js<boolean>(`Boolean(document.querySelector('#composer'))`), "the chat", 60);
  await sleep(1500);

  await step("6 a reply without the browser leaves the panel closed", async () => {
    await focusComposer();
    await app.exchange(id, "hello again");
    await sleep(1500);
    const seen = await panel();
    if (seen.open) throw new Error(JSON.stringify(seen));
    return seen;
  });
  await step("1-3 the agent's first browser step opens the Browser tab, composer keeps focus", async () => {
    await focusComposer();
    const started = Date.now();
    await send("BROWSE https://example.com");
    await until(async () => (await panel()).browser, "the Browser tab", 40);
    const latency = Date.now() - started;
    const seen = await panel();
    await shot("opened-docked.png");
    if (!seen.open || seen.mode !== "docked" || !seen.focus.includes("composer")) throw new Error(JSON.stringify(seen));
    if (!await running()) throw new Error("the reply was no longer running when it opened");
    return { ...seen, msFromSend: latency };
  });
  await step("2 the opened panel then shows the live page without a click", async () => {
    await until(() => js<boolean>(`(() => { const s = document.querySelector('[aria-label="Live browser"]'); return s?.dataset.browserState === 'live' && [...s.querySelectorAll('img')].some((img) => img.naturalWidth > 0); })()`), "the live frame", 40);
    await sleep(500);
    await shot("live-docked.png");
    return await js(`document.querySelector('[aria-label="Live browser"] [role="status"]')?.textContent`);
  });
  await step("4 closing it during the same reply keeps it closed", async () => {
    await js(`document.querySelector('[data-chat-panel-toggle]').click(), 1`);
    await sleep(4000);
    const seen = await panel();
    if (seen.open || !await running()) throw new Error(JSON.stringify({ ...seen, running: await running() }));
    return seen;
  });
  await until(async () => !await running(), "the browsing reply to end", 60);
  await step("8 reloading the chat after a finished browser reply leaves it closed", async () => {
    await browser.send("Page.reload");
    await until(() => js<boolean>(`Boolean(document.querySelector('#composer'))`), "the chat", 60);
    await sleep(3000);
    const seen = await panel();
    if (seen.open) throw new Error(JSON.stringify(seen));
    return seen;
  });
  await step("5 the next browsing reply opens it again", async () => {
    await focusComposer();
    await send("BROWSE https://example.org");
    await until(async () => (await panel()).browser, "the Browser tab again", 40);
    const seen = await panel();
    if (!seen.focus.includes("composer")) throw new Error(JSON.stringify(seen));
    return seen;
  });
  await until(async () => !await running(), "the second browsing reply to end", 60);
  await step("7 in a narrow window it does not float over the chat", async () => {
    await size(1000, 800);
    await browser.send("Page.reload");
    await until(() => js<boolean>(`Boolean(document.querySelector('#composer'))`), "the chat, narrow", 60);
    await sleep(1500);
    if ((await panel()).open) await js(`document.querySelector('[data-chat-panel-toggle]').click(), 1`);
    await sleep(800);
    if ((await panel()).open) throw new Error("could not close the panel first");
    await send("BROWSE https://example.com/narrow");
    await until(running, "the narrow reply to start", 30);
    await sleep(8000);
    const seen = await panel();
    if (seen.open || seen.browser) throw new Error(JSON.stringify(seen));
    return seen;
  });
  await until(async () => !await running(), "the narrow reply to end", 60);
  await step("7 on a phone it does not cover the chat", async () => {
    await size(390, 844, true);
    await browser.send("Page.reload");
    await until(() => js<boolean>(`Boolean(document.querySelector('#composer'))`), "the chat on a phone", 60);
    await sleep(1500);
    if ((await panel()).open) throw new Error("open before the reply");
    await send("BROWSE https://example.net");
    await until(running, "the phone reply to start", 30);
    await sleep(8000);
    const seen = await panel();
    await shot("phone.png");
    if (seen.open || seen.browser) throw new Error(JSON.stringify(seen));
    return seen;
  });
  await until(async () => !await running(), "the phone reply to end", 60);
  const runs = await call<Array<{ runId: string; browser?: boolean; status: string }>>("dashboard:getChatRuns", { key: KEY, id });
  check("runs that used the browser are marked, the others not", runs.filter((run) => run.browser).length === 4 && runs.filter((run) => !run.browser).length === 2, runs.map((run) => Boolean(run.browser)));
} catch (error) {
  check("run finished", false, String(error instanceof Error ? error.stack : error));
} finally {
  process.exit(await app.finish() ? 0 : 1);
}
