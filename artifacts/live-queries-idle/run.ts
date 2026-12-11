// Failure inventory: README.md. A production Perry (`pnpm build` first), headless Chrome, no runner or model.
import assert from "node:assert/strict";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import { resolve, join } from "node:path";
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";
import { perry, sleep } from "../engine-acp/harness";

const output = resolve(process.argv.slice(2).find(arg => !arg.startsWith("--")) ?? "node_modules/.cache/live-queries-idle");
/** `--quick`: renders and the hidden tab only, without the two stalls (about a minute and a half). */
const quick = process.argv.includes("--quick");
const app = await perry({ name: "live-queries-idle", outDir: output, engine: "codex", runnerEnv: home => ({ CODEX_HOME: join(home, "empty-codex"), CLAUDE_CONFIG_DIR: join(home, "empty-claude") }),
  env: { PERRY_EMBED_MODEL: "connector-fixture", PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(resolve("artifacts/connector-details/preload.mjs")).href}` } });
const { KEY, check, notes } = app;
const upstreamPort = Number(new URL(app.BASE).port);

// A proxy between Chrome and Perry that can stall the change streams open through it: their bytes stop, their sockets
// stay open, as a sleeping laptop's or a dead Wi-Fi's would. Calls and new streams pass as usual.
type Stream = { stalled: boolean; upstream: IncomingMessage; response: ServerResponse };
const streams = new Set<Stream>();
const streamOpens: number[] = [];
const proxy = createServer((incoming, outgoing) => {
  const upstream = request({ host: "127.0.0.1", port: upstreamPort, method: incoming.method, path: incoming.url, headers: incoming.headers, agent: false }, (answer) => {
    outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
    if (incoming.url !== "/api/backend/events") { answer.pipe(outgoing); return; }
    const stream: Stream = { stalled: false, upstream: answer, response: outgoing };
    streams.add(stream);
    streamOpens.push(Date.now());
    answer.on("data", (chunk) => { if (!stream.stalled) outgoing.write(chunk); });
    answer.on("end", () => { if (!stream.stalled) outgoing.end(); });
    outgoing.on("close", () => { answer.destroy(); streams.delete(stream); });
  });
  upstream.on("error", () => outgoing.destroy());
  incoming.pipe(upstream);
});
await new Promise<void>(done => proxy.listen(0, "127.0.0.1", done));
const BASE = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;
const stall = () => { for (const stream of streams) stream.stalled = true; };

// Counts React components that rendered in each commit, by where they draw: a component whose fiber was worked on in a
// commit and whose render ran (PerformedWork) counts; one a memo or a bailout skipped does not.
const RENDER_HOOK = `(() => {
  const seen = new WeakMap();
  const counts = { total: 0, sidebar: 0, main: 0, messageRows: 0, chatRows: 0, commits: 0 };
  window.__renders = counts;
  const host = (fiber) => { for (let at = fiber; at; at = at.child) if (at.tag === 5) return at.stateNode; return null; };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true, isDisabled: false, renderers: new Map(),
    inject(renderer) { const id = this.renderers.size + 1; this.renderers.set(id, renderer); return id; },
    checkDCE() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, setStrictMode() {},
    onCommitFiberRoot(_id, root) {
      counts.commits++;
      const stack = [root.current];
      while (stack.length) {
        const fiber = stack.pop();
        if (fiber.sibling) stack.push(fiber.sibling);
        if (fiber.child) stack.push(fiber.child);
        if (![0, 1, 11, 14, 15].includes(fiber.tag)) continue;
        let token = seen.get(fiber) || (fiber.alternate && seen.get(fiber.alternate));
        const rendered = !token || (token.last !== fiber && (fiber.flags & 1) === 1);
        if (!token) token = {};
        seen.set(fiber, token);
        if (fiber.alternate) seen.set(fiber.alternate, token);
        token.last = fiber;
        if (!rendered) continue;
        counts.total++;
        // The chat's message rows and the sidebar's chat rows, known by their props (names are minified).
        const props = fiber.memoizedProps || {};
        if ('message' in props && 'latest' in props && 'assistant' in props) counts.messageRows++;
        if ('chat' in props && 'active' in props && 'onRename' in props) counts.chatRows++;
        const node = host(fiber);
        if (node && node.closest && node.closest('[data-sidebar="sidebar"]')) counts.sidebar++;
        else if (node && node.closest && node.closest('main')) counts.main++;
      }
    },
  };
})();`;

let browser: Awaited<ReturnType<typeof app.openBrowser>> | undefined;
let connected: any;
let completed = false;
app.start("server");
try {
  await app.until(() => fetch(`${app.BASE}/api/backend/http/health`).then(r => r.ok), "production server");
  await app.call("dashboard:skipOnboarding", { key: KEY });
  // Twenty chats with a few messages each, so the sidebar and the open chat have rows to draw.
  const chats: string[] = [];
  for (let index = 0; index < 20; index++) {
    const id = await app.call<string>("dashboard:createChat", { key: KEY });
    await app.call("dashboard:renameChat", { key: KEY, id, title: `Fixture chat ${index}` });
    const { threadId } = await app.conversation(id);
    await app.call("agentStore:saveMessages", { threadId, messages: Array.from({ length: index === 0 ? 30 : 2 }, (_, turn) => ({ role: turn % 2 ? "assistant" : "user", content: `Fixture message ${turn} of chat ${index}.` })) });
    chats.push(id);
  }
  const [open, renamed, other] = chats;
  const openThread = (await app.conversation(open)).threadId as string;

  const { chromium } = await import(pathToFileURL(process.env.PERRY_E2E_PLAYWRIGHT ?? join(homedir(), ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs")).href);
  browser = await app.openBrowser();
  connected = await chromium.connectOverCDP(`http://127.0.0.1:${browser.port}`);
  const context = connected.contexts()[0];
  await context.addInitScript(RENDER_HOOK);
  const page = context.pages()[0];
  const calls: Array<{ at: number; path: string }> = [];
  page.on("request", (sent: any) => { if (sent.url().endsWith("/api/backend/call")) calls.push({ at: Date.now(), path: sent.postDataJSON()?.path }); });
  const since = (at: number) => calls.filter(call => call.at >= at);
  const shows = (text: string) => page.getByText(text, { exact: true }).first().waitFor({ timeout: 5_000 }).then(() => true, () => false);

  // The proxy's origin is a site of its own: its key is given there.
  await page.goto(BASE);
  await page.evaluate((key: string) => localStorage.setItem("perry.dashboard.key", key), KEY);
  await page.goto(`${BASE}/chat/${open}`);
  await page.getByText("Fixture message 29 of chat 0.", { exact: true }).waitFor({ timeout: 30_000 });
  await page.getByText("Fixture chat 19", { exact: true }).first().waitFor({ timeout: 30_000 });
  await sleep(2_000);

  // --- Renders: one field of one other chat changes (its name). Everything else in the answer says the same.
  const renders = async (write: () => Promise<unknown>, shown: string) => {
    await sleep(1_000);
    const before = await page.evaluate(() => ({ ...(window as any).__renders }));
    await write();
    await shows(shown);
    await sleep(1_500);
    const after = await page.evaluate(() => ({ ...(window as any).__renders }));
    return Object.fromEntries(Object.keys(after).map(key => [key, after[key] - before[key]]));
  };
  notes.rendersRenameOtherChat = await renders(() => app.call("dashboard:renameChat", { key: KEY, id: other, title: "Renamed while open" }), "Renamed while open");
  notes.rendersPinOpenChat = await renders(() => app.call("dashboard:setChatPinned", { key: KEY, id: open, pinned: true }), "Fixture chat 0");
  notes.rendersNewMessageInOpenChat = await renders(() => app.call("agentStore:saveMessages", { threadId: openThread, messages: [{ role: "assistant", content: "One more message." }] }), "One more message.");
  check("rendersMeasured", true);

  // --- Main-thread paints for one indicator alone on an idle page, over 4 s, smooth (as before) and stepped. Nothing
  // else on the page moves: no reply is running and the composer's caret is not blinking. Headless Chrome draws a
  // frame every vsync whatever changed, so frames presented (what the stepped pulse and ring save) are not countable
  // here; the shimmer, which repaints its gradient, is.
  const session = await context.newCDPSession(page);
  const frames = async (className: string, style = "") => {
    await page.evaluate(([name, css]: string[]) => {
      (document.activeElement as HTMLElement | null)?.blur();
      const probe = document.createElement("span");
      probe.id = "frame-probe";
      probe.className = name;
      probe.setAttribute("style", `position:fixed;left:8px;top:8px;width:12px;height:12px;border-radius:9999px;border:1.5px solid;border-top-color:transparent;${css}`);
      probe.textContent = name.includes("shimmer") ? "Thinking" : "";
      document.body.append(probe);
    }, [className, style]);
    await sleep(500);
    const events: Array<{ name: string }> = [];
    const collect = (data: { value: Array<{ name: string }> }) => { events.push(...data.value); };
    session.on("Tracing.dataCollected", collect);
    await session.send("Tracing.start", { categories: "devtools.timeline", transferMode: "ReportEvents" });
    await sleep(4_000);
    const done = new Promise<void>(finish => session.once("Tracing.tracingComplete", () => finish()));
    await session.send("Tracing.end");
    await done;
    session.off("Tracing.dataCollected", collect);
    await page.evaluate(() => document.getElementById("frame-probe")?.remove());
    await sleep(500);
    return events.filter(event => event.name === "Paint").length;
  };
  notes.paintsIn4s = {
    none: await frames(""),
    spinSmooth: await frames("animate-spin"),
    spinStepped: await frames("animate-status-spin"),
    pulseSmooth: await frames("animate-pulse"),
    pulseStepped: await frames("animate-status-pulse"),
    shimmerSmooth: await frames("shimmer", "border:0;width:auto;height:auto;animation-timing-function:linear"),
    shimmerStepped: await frames("shimmer", "border:0;width:auto;height:auto"),
  };
  await session.detach();

  // --- A hidden tab: another tab brought to the front hides this one, as switching tabs does.
  const cover = await context.newPage();
  await cover.goto("about:blank");
  await cover.bringToFront();
  await sleep(500);
  let hiddenHow = "another tab in front";
  if (await page.evaluate(() => document.visibilityState) !== "hidden") {
    // Headless Chrome that keeps every tab visible: the page is told so the way a browser tells it.
    hiddenHow = "visibilityState emulated (headless kept the tab visible)";
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (window as any).__hidden ? "hidden" : "visible" });
      Object.defineProperty(document, "hidden", { configurable: true, get: () => Boolean((window as any).__hidden) });
      (window as any).__hidden = true;
      document.dispatchEvent(new Event("visibilitychange"));
    });
  }
  notes.hiddenHow = hiddenHow;
  assert.equal(await page.evaluate(() => document.visibilityState), "hidden");
  await sleep(1_000);
  const hiddenFrom = Date.now();
  for (let round = 0; round < 10; round++) {
    await app.call("agentStore:saveMessages", { threadId: openThread, messages: [{ role: "assistant", content: `Written while hidden ${round}.` }] });
    await app.call("dashboard:renameChat", { key: KEY, id: renamed, title: `Hidden rename ${round}` });
    await app.call("notes:create", { key: KEY, title: `Hidden note ${round}`, content: "Written while the tab was hidden." });
    await sleep(300);
  }
  await sleep(3_000);
  const whileHidden = since(hiddenFrom);
  notes.callsWhileHidden = whileHidden.length;
  notes.callsWhileHiddenByName = Object.fromEntries([...new Set(whileHidden.map(call => call.path))].map(path => [path, whileHidden.filter(call => call.path === path).length]));
  check("hiddenTabAsksNothingWhileWritesHappen", whileHidden.filter(call => call.path !== "pet:openRequest").length === 0);

  const shownFrom = Date.now();
  if (hiddenHow === "another tab in front") { await page.bringToFront(); await cover.close(); }
  else await page.evaluate(() => { (window as any).__hidden = false; document.dispatchEvent(new Event("visibilitychange")); });
  const caughtUp = await shows("Written while hidden 9.") && await shows("Hidden rename 9");
  notes.catchUpMs = Date.now() - shownFrom;
  notes.callsOnShow = since(shownFrom).filter(call => call.at - shownFrom < 3_000).length;
  check("shownTabCatchesUp", caughtUp);

  if (quick) { completed = true; throw new Error("quick"); }
  // --- A change stream that goes silent with its socket open: the page opens another and is current again.
  const stalledAt = Date.now();
  const opensBefore = streamOpens.length;
  stall();
  await app.call("dashboard:renameChat", { key: KEY, id: renamed, title: "Renamed during the stall" });
  let reopenedMs: number | null = null;
  for (let waited = 0; waited < 60_000; waited += 250) {
    if (streamOpens.length > opensBefore) { reopenedMs = streamOpens[opensBefore] - stalledAt; break; }
    await sleep(250);
  }
  notes.stalledStreamReopenedMs = reopenedMs;
  check("stalledStreamReopensWithinWatchdog", reopenedMs !== null && reopenedMs <= 45_000);
  check("pageCurrentAfterStall", reopenedMs !== null && await shows("Renamed during the stall"));

  // --- Silent for longer than a keep-alive, then shown again: opened again at once, not after the full silence.
  stall();
  const quietAt = Date.now();
  const opensQuiet = streamOpens.length;
  await sleep(22_000);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const shownAt = Date.now();
  let revivedMs: number | null = null;
  for (let waited = 0; waited < 20_000; waited += 100) {
    if (streamOpens.length > opensQuiet) { revivedMs = streamOpens[opensQuiet] - shownAt; break; }
    await sleep(100);
  }
  notes.quietBeforeShowMs = shownAt - quietAt;
  notes.reopenedAfterShowMs = revivedMs;
  check("quietStreamReopensWhenShown", revivedMs !== null && revivedMs < 2_000);
  completed = true;
} catch (error) {
  if (!(quick && completed)) {
    notes.error = String(error);
    check("completed", false);
  }
} finally {
  for (const stream of streams) { stream.upstream.destroy(); stream.response.destroy(); }
  await connected?.close().catch(() => {});
  proxy.close();
  process.exitCode = await app.finish({ acceptance: completed ? "completed" : "incomplete" }) ? 0 : 1;
}
