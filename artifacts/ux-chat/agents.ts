/**
 * The agents of a chat, end to end: one throwaway Perry (the real runner driving the fake Grok agent) with every kind
 * of agent a chat can have, each opened from the chat into its panel in headless Chrome. See README.md.
 *   bun artifacts/ux-chat/agents.ts <outDir> [--label before|after]
 * "before" only photographs where a click goes, on a build of the code before agents opened in the panel.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";

const argv = process.argv.slice(2);
const flag = (name: string) => { const at = argv.indexOf(name); return at >= 0 ? argv.splice(at, 2)[1] : undefined; };
const LABEL = flag("--label") ?? "after";
const OUT = resolve(argv[0] ?? join(REPO, "node_modules", ".cache", "ux-chat-agents"));
mkdirSync(OUT, { recursive: true });

const world = mkdtempSync(join(tmpdir(), "ux-agents-world-"));
const [bin, acp, home] = ["bin", "acp", "home"].map((dir) => join(world, dir));
for (const dir of [bin, acp, home, join(home, ".codex"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
writeFileSync(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
chmodSync(join(bin, "grok"), 0o755);
writeFileSync(join(acp, "grok-signed-in"), "yes");

const app = await perry({
  name: "ux-agents", outDir: OUT, engine: "grok", host: "127.0.0.1",
  runnerEnv: () => ({
    PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: home, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
    FAKE_ACP_HOME: acp, FAKE_ACP_LOGIN_MS: "300", PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, PERRY_NPM_REGISTRY: "http://127.0.0.1:9", NO_COLOR: "1",
  }),
  env: {
    PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "",
    PERRY_EMBED_MODEL: "choose-engine-fixture",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(join(REPO, "artifacts", "choose-engine", "embedding.mjs")).href}`,
  },
});
const { BASE, KEY, check, until } = app;
const call = app.call as <T = unknown>(path: string, args?: Record<string, unknown>) => Promise<T>;
const idle = async (id: string) => !(await app.getChat(id)).isRunning;

let browser: Awaited<ReturnType<typeof app.openBrowser>>;
const js = <T = unknown>(expression: string, timeoutMs?: number) => browser.evaluate(expression, timeoutMs) as Promise<T>;
/** A function run in the page with these values: its text never changes with them. */
const page = async <T, A extends unknown[]>(run: (...args: A) => T, ...args: A): Promise<Awaited<T>> => {
  const { result: { objectId } } = await browser.send("Runtime.evaluate", { expression: "globalThis" });
  const answer = await browser.send("Runtime.callFunctionOn", { objectId, functionDeclaration: String(run), arguments: args.map((value) => ({ value })), awaitPromise: true, returnByValue: true });
  if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text);
  return answer.result.value;
};
const has = (selector: string) => page((css) => Boolean(document.querySelector(css)), selector);
const shot = async (name: string) => {
  await sleep(400);
  const image = await browser.send("Page.captureScreenshot", { format: "png" }) as { data: string };
  writeFileSync(join(OUT, `${LABEL}-${name}.png`), Buffer.from(image.data, "base64"));
};
const step = async (name: string, run: () => Promise<unknown>) => {
  try { check(name, true, await run()); }
  catch (error) {
    check(name, false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1500));
    try { await shot(`FAILED-${name}`); } catch { /* the browser may be the thing that failed */ }
  }
};
const expect = (ok: unknown, what: string) => { if (!ok) throw new Error(what); };
const size = async (width: number, height = 800, mobile = false) => { await browser.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile }); await sleep(500); };
const theme = async (value: "light" | "dark") => { await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] }); await sleep(300); };
const CODES: Record<string, number> = { Enter: 13, Escape: 27, Delete: 46, ArrowRight: 39, ArrowLeft: 37 };
const press = async (key: string) => {
  const event = { key, code: key, windowsVirtualKeyCode: CODES[key] };
  await browser.send("Input.dispatchKeyEvent", { type: key === "Enter" ? "keyDown" : "rawKeyDown", ...event, ...(key === "Enter" ? { text: "\r" } : {}) });
  await browser.send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
  await sleep(150);
};
/** The middle of the first visible match, and what is there instead when it is covered or out of sight. */
const spot = (selector: string) => page((css) => {
  const node = [...document.querySelectorAll(css)].find((item) => item.getClientRects().length);
  if (!node) return null;
  const box = node.getBoundingClientRect();
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const at = document.elementFromPoint(x, y);
  return { x, y, over: node.contains(at) ? null : at?.outerHTML.slice(0, 200) ?? "nothing" };
}, selector);
/** Scroll to it as a reader does, with the wheel first: until then the chat keeps itself at its end. */
const reach = async (selector: string, block: ScrollLogicalPosition = "center") => {
  await until(async () => Boolean(await spot(selector)), `${selector} in the page`, 20);
  if (block === "center") {
    await browser.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: (await spot(selector))!.x, y: 300, deltaX: 0, deltaY: -120 });
    await sleep(300);
  }
  await page((css, to) => [...document.querySelectorAll(css)].find((item) => item.getClientRects().length)?.scrollIntoView({ block: to, inline: "nearest" }), selector, block);
  await sleep(250);
};
/** A real click in the middle of the first visible match, with the page as it is (nothing scrolled for it unless asked, but the tab bar to a tab). It must land on it. */
const click = async (selector: string, { button = "left", modifiers = 0, scroll = false }: { button?: "left" | "middle"; modifiers?: number; scroll?: boolean } = {}) => {
  await until(async () => Boolean(await spot(selector)), `${selector} to click`, 20);
  if (scroll) await reach(selector);
  // A toast over the panel goes by itself.
  else await until(() => js<boolean>(`!document.querySelector("[data-sonner-toast]")`), "the toasts gone", 20);
  if (selector.startsWith("[data-panel-tab=")) await reach(selector, "nearest");
  const { over, ...point } = (await spot(selector))!;
  expect(!over, `${selector} is covered at ${Math.round(point.x)}, ${Math.round(point.y)} by ${over}`);
  await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  for (const type of ["mousePressed", "mouseReleased"]) await browser.send("Input.dispatchMouseEvent", { type, ...point, button, modifiers, clickCount: 1 });
  await sleep(250);
};
const openChat = async (id: string) => {
  await browser.send("Page.navigate", { url: `${BASE}/chat/${id}` });
  await until(() => page((path) => location.pathname === path && Boolean(document.querySelector("#composer")) && !document.querySelector("[data-skeleton]"), `/chat/${id}`), `chat ${id} open`, 30);
  await sleep(600);
};
const tab = (id: string) => `[data-panel-tab="${id}"]`;
const row = (id: string) => `#content [data-agent="${id}"]`;
const view = (id: string) => `[data-agent-view="${id}"]`;
const text = (selector: string) => page((css) => document.querySelector<HTMLElement>(css)?.innerText ?? "", selector);
const shown = (id: string, words: string, seconds = 30) => until(async () => (await text(view(id))).includes(words), `"${words}" in ${id}`, seconds);
const tabs = () => js<string[]>(`[...document.querySelectorAll('[data-panel-tab]')].map((node) => node.dataset.panelTab)`);
const selected = () => js<string | undefined>(`document.querySelector('[data-panel-tab][aria-selected="true"]')?.dataset.panelTab`);
const pages = async () => (await fetch(`http://127.0.0.1:${browser.port}/json/list`).then((r) => r.json()) as Array<{ id: string; type: string; url: string }>).filter((page) => page.type === "page");

/** The words a person would have written, put in place of the fake agent's commands once their turns are over. */
const patch = (table: string, id: string, change: (doc: Record<string, any>) => void) => {
  const doc = JSON.parse(app.sql<{ doc: string }>(`SELECT doc FROM "doc_${table}" WHERE _id = ?`, [id])[0]!.doc);
  change(doc);
  app.sql(`UPDATE "doc_${table}" SET doc = ? WHERE _id = ?`, [JSON.stringify(doc), id]);
};
const reword = (thread: string, words: Array<[string, string]>) => {
  for (const message of app.rows("agentMessages").filter((item) => item.threadId === thread)) {
    const swap = words.find(([from]) => typeof message.text === "string" && message.text.startsWith(from));
    if (swap) patch("agentMessages", message._id, (doc) => { doc.text = swap[1]; doc.message.content = typeof doc.message.content === "string" ? swap[1] : [{ type: "text", text: swap[1] }]; });
  }
  const chat = app.rows("conversations").find((item) => item.threadId === thread)?._id;
  const runs = new Set(app.rows("runs").filter((item) => item.conversationId === chat).map((item) => item._id));
  for (const span of app.rows("runSpans").filter((item) => item.kind === "commentary" && runs.has(item.runId))) {
    const swap = words.find(([from]) => span.output?.startsWith(from));
    if (swap) patch("runSpans", span._id, (doc) => { doc.output = swap[1]; });
  }
};
const task = (id: string) => app.rows("tasks").find((item) => item._id === id)!;
const HOTELS = "Three hotels within your budget.\n\n| Hotel | Night | Walk to the river |\n| --- | --- | --- |\n| Casa Amarela | €118 | 4 min |\n| The Tile House | €131 | 9 min |\n| Miradouro Rooms | €96 | 14 min |\n\n**Casa Amarela** is the best fit: quiet street, free cancellation until 2 October.";

try {
  app.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
  const runner = app.start("runner");
  await until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "the runner with Grok signed in", 120);
  await call("installation:setDefaultAccess", { access: "supervised" });
  await call("dashboard:skipOnboarding", { key: KEY });
  const token = (JSON.parse(readFileSync(join(app.home, "runner.json"), "utf8")) as { token: string }).token;

  // --- The chat and its agents -------------------------------------------------------------------------------------
  const chat = await call<string>("dashboard:createChat", { key: KEY });
  await call("dashboard:renameChat", { key: KEY, id: chat, title: "Autumn in Lisbon" });
  const thread = (await app.conversation(chat)).threadId as string;
  await app.exchange(chat, `SAY ${JSON.stringify(`Happy to help plan it.\n\n${Array.from({ length: 12 }, (_, i) => `**Day ${i + 1}.** A slow morning, one sight before lunch, and the late afternoon left open for walking, a ferry or a swim, depending on the weather.`).join("\n\n")}`)}`);
  // A task tracked in this chat's own turn: no chat of its own.
  await app.exchange(chat, `TOOLS ${JSON.stringify([["start_task", { title: "Check the train times", prompt: "Find the fastest morning train from Porto to Lisbon on 4 October." }]])}`);
  const tracked = app.rows("tasks").find((item) => item.title === "Check the train times")!._id;
  await app.exchange(chat, `TOOLS ${JSON.stringify([["set_plan", { taskId: tracked, steps: [{ title: "Read the timetable", status: "done" }, { title: "Compare the fares", status: "done" }] }], ["finish_task", { taskId: tracked, outcome: "done", summary: "The 08:39 from Porto Campanhã arrives at 11:36 and costs €32 in second class." }]])}`);
  // Background tasks started in one turn, each with a chat of its own: one finished, one that failed, one that asks.
  await app.exchange(chat, `TOOLS ${JSON.stringify([
    ["queue_task", { title: "Compare three hotels", prompt: `RESULT ${HOTELS}` }],
    ["queue_task", { title: "Book the tram tour", prompt: "FINISH failed The tour company's site is closed for maintenance until Monday." }],
    ["queue_task", { title: "Reserve a dinner table", prompt: "FINISH blocked Should I book the table by the window for 20:30?" }],
  ])}`);
  const [hotels, failed, asks] = ["Compare three hotels", "Book the tram tour", "Reserve a dinner table"].map((title) => app.rows("tasks").find((item) => item.title === title)!._id);
  for (const [id, status] of [[hotels, "done"], [failed, "failed"], [asks, "blocked"]] as const) await until(() => task(id).status === status, `"${task(id).title}" ${status}`, 120);
  // Their outcomes come back to the chat, each in a turn of its own; then a file the tracked task made.
  await until(async () => [hotels, failed, asks].every((id) => app.rows("taskHandoffs").some((item) => item.taskId === id && item.state === "answered")) && await idle(chat), "the outcomes told in the chat", 120);
  const plan = join(world, "day-plan.md");
  writeFileSync(plan, "# Twelve slow days\n\n1. Alfama on foot\n2. The river and Belém\n");
  await call("library:add", { path: plan, how: "added", by: "perry", conversationId: chat });
  await until(() => app.rows("workspaceFiles").length > 0, "the file registered", 30);
  patch("workspaceFiles", app.rows("workspaceFiles")[0]!._id, (doc) => { doc.taskId = tracked; });

  // The engine's own sub-agents, on a turn still going: told to Perry as the runner tells them.
  // Grok runs one turn at a time, so it is stopped before anything else is asked to run.
  let turn = "";
  const startTurn = async (ask: string, says: string) => {
    const command = `LINGER 900 ${JSON.stringify(says)}`;
    await call("dashboard:sendChat", { key: KEY, id: chat, text: command });
    await until(() => app.turnsOf(chat).some((item) => item.status === "running"), "the long turn running", 60);
    turn = app.turnsOf(chat).find((item) => item.status === "running")!._id;
    // Its message is the turn's own until the turn is over.
    app.sql(`UPDATE "doc_codexTurns" SET doc = json_set(doc, '$.prompt', ?) WHERE _id = ?`, [ask, turn]);
  };
  const tell = (agents: object[], spans: object[] = []) => call("codex:traceTurn", { token, id: turn, agents, spans });
  await startTurn("Which museums are open on our Monday there?", "I'm asking two agents: one for the museums, one for the weather.");
  const t0 = Date.now();
  const span = (callId: string, agent: string, kind: string, name: string, status: string, at: number, output?: string) => ({ callId, agent, kind, name, status, startedAt: at, ...(status === "running" ? {} : { durationMs: 1400 }), ...(output ? { output } : {}) });
  await tell([
    { id: "sub-museums", title: "Find museums open on Monday", prompt: "List museums in Lisbon that open on Mondays, with hours and ticket prices. Skip anything that needs booking a month ahead.", status: "running" },
    { id: "sub-empty", title: "Look up the weather", status: "done" },
  ], [span("m1", "sub-museums", "webSearch", "Lisbon museums open Monday", "ok", t0)]);
  const sub = (id: string) => app.rows("conversations").find((item) => item.providerAgent?.id === id)!._id;
  const [museums, empty] = [sub("sub-museums"), sub("sub-empty")];
  reword(thread, [["SAY ", "Help me plan twelve slow days in Lisbon this October."], ["TOOLS [[\"start_task\"", "Which morning train should we take from Porto?"], ["TOOLS [[\"set_plan\"", "And what does it cost?"],
    ["Called start_task", "I'm checking the timetable now."], ["TOOLS [[\"queue_task\"", "Compare hotels, book the tram tour and reserve a table for the first night."], ["Called queue_task", "All three are under way."],
    ["Called set_plan", "The 08:39 from Porto Campanhã is the best one: 2 h 57 min, €32 in second class."], ["Back from the task", "One of the agents came back; its result is above."]]);
  patch("tasks", hotels, (doc) => { doc.prompt = "Compare three hotels in Alfama under €140 a night for 4 to 15 October, walking distance to the river."; });
  patch("tasks", failed, (doc) => { doc.prompt = "Book two seats on the Saturday tram tour."; });
  const own = (id: string) => app.rows("conversations").find((item) => item._id === task(id).conversationId)!.threadId as string;
  reword(own(failed), [["Finished the task", "I could not book it."]]);
  reword(own(asks), [["Finished the task", "There is one table left with a view."]]);
  patch("tasks", asks, (doc) => { doc.prompt = "Reserve a table for two on our first evening, somewhere with a view."; });
  const ids = { tracked: `task:${tracked}`, hotels: `task:${hotels}`, failed: `task:${failed}`, asks: `task:${asks}`, museums: `agent:${museums}`, empty: `agent:${empty}` };

  browser = await app.openBrowser();
  await size(1440, 900);
  await theme("light");
  await openChat(chat);

  if (LABEL === "before") {
    for (const [name, id] of [["finished", tracked], ["working", museums]] as const) {
      await openChat(chat);
      await reach(row(id));
      await shot(`${name}-chat`);
      await click(row(id));
      await sleep(2500);
      app.notes[name] = await js(`location.pathname + location.search`);
      for (const [look, mode] of [["", "light"], ["-dark", "dark"]] as const) {
        await theme(mode);
        await shot(`${name}-wide${look}`);
        await size(390, 844, true);
        await shot(`${name}-narrow${look}`);
        await size(1440, 900);
      }
      await theme("light");
    }
    check("photographed", true);
  } else {
    const where = `/chat/${chat}`;
    const stay = async () => expect(await js(`location.pathname + location.search`) === where, `the page went to ${await js(`location.href`)}`);

    await step("rowOpensInThePanelAndTheChatStays", async () => {
      await js(`document.querySelector('#composer').focus(), true`);
      await browser.send("Input.insertText", { text: "a draft that stays" });
      // Scrolled away from the end, as someone reading back is.
      await reach(row(tracked));
      await shot("chat-before-click");
      // The panel narrows the chat, so its lines wrap anew: the row clicked must stay where it was, give or take a line.
      const at = () => page((css) => Math.round(document.querySelector(css)!.getBoundingClientRect().top), row(tracked));
      const before = await at();
      await click(row(tracked));
      await shown(ids.tracked, "08:39");
      await sleep(400);
      await stay();
      const after = await at();
      const state = { before, after, tab: await selected(), draft: (await text("#composer")).trim(), focus: await js(`document.activeElement?.dataset.panelTab`) };
      expect(Math.abs(after - before) < 80, JSON.stringify(state));
      expect(state.tab === ids.tracked && state.focus === ids.tracked && state.draft === "a draft that stays", JSON.stringify(state));
      const words = await text(view(ids.tracked));
      for (const part of ["fastest morning train", "2/2", "08:39", "Completed in"]) expect(words.includes(part), `"${part}" missing from: ${words}`);
      await shot("tracked-finished-wide");
      return state;
    });

    await step("severalTabsEachOnce", async () => {
      const said = await text(row(hotels));
      // The row is its title and state only (T3 Code's subagent row); what it said is in the panel.
      expect(said.includes("Compare three hotels") && said.includes("Completed") && !said.includes("Casa Amarela"), `the row is not its title and state: ${said}`);
      await click(row(hotels), { scroll: true });
      await shown(ids.hotels, "Casa Amarela");
      expect((await text(view(ids.hotels))).split("Three hotels within").length === 2, "the result is said once");
      await shot("finished-wide");
      await click(row(museums), { scroll: true });
      await shown(ids.museums, "Working for");
      await click(row(hotels), { scroll: true });
      await sleep(300);
      expect(JSON.stringify(await tabs()) === JSON.stringify([ids.tracked, ids.hotels, ids.museums]) && await selected() === ids.hotels, `${await tabs()} on ${await selected()}`);
      // The tab already shown, asked for again, takes focus too.
      await js(`document.querySelector('#composer').focus(), true`);
      await click(row(hotels), { scroll: true });
      expect(await js(`document.activeElement?.dataset.panelTab`) === ids.hotels, "the tab shown did not take focus");
      // Escape closes the panel, not the reply going on in the chat.
      await press("Escape");
      await until(() => js<boolean>(`!document.querySelector('[data-chat-panel]')?.hasAttribute("data-open")`), "Escape to close the panel", 10);
      await sleep(1500);
      expect(app.turnsOf(chat).some((item) => item._id === turn && item.status === "running" && !item.stopRequested), "Escape in the panel stopped the chat's reply");
      await click(row(hotels), { scroll: true });
      await until(async () => await selected() === ids.hotels, "the panel again", 10);
      await stay();
      return await js(`[...document.querySelectorAll('[data-panel-tab]')].map((node) => [node.innerText, node.querySelector('[data-provider]')?.dataset.provider])`);
    });

    await step("subAgentUpdatesLive", async () => {
      await click(tab(ids.museums));
      await shown(ids.museums, "List museums");
      await tell([{ id: "sub-museums", status: "running", text: "Two so far: the tile museum and the maritime museum." }],
        [span("m2", "sub-museums", "webSearch", "tile museum Lisbon opening hours", "running", Date.now())]);
      await shown(ids.museums, "Two so far");
      const clock = await text(`${view(ids.museums)} [data-agent-time]`);
      await sleep(1600);
      const later = await text(`${view(ids.museums)} [data-agent-time]`);
      expect(clock !== later && later.startsWith("Working for"), `${clock} → ${later}`);
      await shot("working-wide");
      await theme("dark");
      await shot("working-wide-dark");
      await click(tab(ids.hotels));
      await shown(ids.hotels, "Casa Amarela");
      await shot("finished-wide-dark");
      await theme("light");
      await click(tab(ids.museums));
      await tell([{ id: "sub-museums", status: "done", text: "Three museums open on Mondays:\n\n1. **Maritime museum**, 10:00 to 18:00, €8\n2. **Design museum**, 11:00 to 19:00, free\n3. **Puppet museum**, 10:00 to 17:00, €7" }], [span("m2", "sub-museums", "webSearch", "tile museum Lisbon opening hours", "ok", Date.now() - 2000)]);
      await shown(ids.museums, "Puppet museum");
      await shown(ids.museums, "Completed in");
      await shot("sub-agent-finished-wide");
      return { clock, later };
    });

    await step("littleRecordedSaysSo", async () => {
      await click(row(empty), { scroll: true });
      await shown(ids.empty, "Nothing was recorded");
      await shot("little-recorded");
      return await text(view(ids.empty));
    });

    await step("escapeInTheChatStillStopsTheReply", async () => {
      expect(app.turnsOf(chat).some((item) => item._id === turn && item.status === "running" && !item.stopRequested), "no reply going on to stop");
      // Focus on the row the panel was opened from, in the chat, with the panel still open beside it.
      await page((css) => document.querySelector<HTMLElement>(css)!.focus({ preventScroll: true }), row(empty));
      await press("Escape");
      await until(() => idle(chat), "Escape in the chat to stop its reply", 60);
      expect(await selected() === ids.empty, "Escape in the chat closed the panel too");
      await stay();
      return true;
    });
    if (!await idle(chat)) { await call("dashboard:stopChat", { key: KEY, id: chat }); await until(() => idle(chat), "the long turn stopped", 60); }

    await step("failedSaysWhyWithRetry", async () => {
      await click(row(failed), { scroll: true });
      await shown(ids.failed, "closed for maintenance");
      const words = await text(view(ids.failed));
      expect(words.includes("Retry") && words.includes("Failed"), words);
      await shot("failed-wide");
      return words;
    });

    await step("questionAnsweredInTheTab", async () => {
      await click(row(asks), { scroll: true });
      await shown(ids.asks, "table by the window");
      await shown(ids.asks, "Needs you");
      await click(`${view(ids.asks)} [data-answer] input`);
      await browser.send("Input.insertText", { text: "Yes, for two" });
      // Half an answer outlives another tab.
      await click(tab(ids.failed));
      await click(tab(ids.asks));
      await until(() => js<boolean>(`document.querySelector('[data-answer] input')?.value === "Yes, for two"`), "the half-written answer", 10);
      await shot("question-wide");
      await click(`${view(ids.asks)} [data-answer] input`);
      await press("Enter");
      await until(() => task(asks).status === "done", "the answered task done", 90);
      await shown(ids.asks, "Completed in");
      await stay();
      return { result: task(asks).result };
    });

    const told = () => app.rows("taskHandoffs").some((item) => item.taskId === asks && item.outcome === "done" && item.state === "answered");
    if (task(asks).status === "done") await until(async () => told() && await idle(chat), "the answered task's outcome told", 60);
    const list = "Here is the list so far. Two light jumpers, four shirts, walking shoes already worn in, a hat for the ferry, a small day bag, and swimwear in case the last week stays warm. I am checking the forecast before adding anything for rain, and what the hotel lends, so you carry less on the hills.";
    const working = await call<string>("tasks:queue", { title: "Draft the packing list", origin: chat, prompt: `Write a packing list for twelve days of mild weather.\n\nLINGER 900 ${JSON.stringify(list)}` });
    await step("backgroundTaskStreamsTakesAnUpdateAndStops", async () => {
      await until(() => Boolean(task(working).conversationId) && app.turnsOf(task(working).conversationId).some((item) => item.status === "running"), "the task working", 90);
      const id = `task:${working}`;
      patch("tasks", working, (doc) => { doc.prompt = "Write a packing list for twelve days of mild weather."; });
      // Started after the last reply: listed in the Agents surface.
      await click("[data-panel-add]");
      await click('[data-menu-surface="agents"]');
      await click(`[data-surface="agents"] [data-agent="${working}"]`);
      await until(() => page((css) => (document.querySelector(css)?.textContent.length ?? 0) > 5, `${view(id)} [data-live-reply] [data-cite-text]`), "the live reply", 60);
      const length = () => page((css) => document.querySelector(css)!.textContent.length, `${view(id)} [data-live-reply]`);
      const was = await length();
      await sleep(3000);
      const now = await length();
      expect(now > was, `the reply did not grow: ${was} → ${now}`);
      await shot("task-working-wide");
      await click(`${view(id)} [data-task-steering] input`);
      await browser.send("Input.insertText", { text: "Add a rain jacket" });
      await press("Enter");
      await shown(id, "Add a rain jacket");
      expect(task(working).steering?.[0]?.text === "Add a rain jacket", "the update did not reach the task");
      const words = await text(view(id));
      expect(!/set_plan|Original task brief|Background task/.test(words) && words.split("Add a rain jacket").length === 2, `the agent's prompt shows: ${words.slice(0, 600)}`);
      await shot("task-updated");
      await click(`${view(id)} [data-agent-stop]`);
      await until(() => js<boolean>(`Boolean(document.querySelector('[data-slot="alert-dialog-content"]'))`), "the question before stopping", 10);
      await sleep(300);
      await js(`[...document.querySelectorAll('[data-slot="alert-dialog-content"] button')].find((node) => node.innerText === "Stop").click(), true`);
      await until(() => task(working).status === "cancelled", "the task stopped", 30);
      await until(() => !app.turnsOf(task(working).conversationId).some((item) => item.status === "running"), "its turn stopped", 60);
      await shown(id, "Stopped in");
      await stay();
      return { was, now };
    });

    await step("approvalAnsweredInTheTab", async () => {
      const chatOf = task(hotels).conversationId as string;
      await call("dashboard:sendChat", { key: KEY, id: chatOf, text: "RUN echo checking the hotel list" });
      await click(tab(ids.hotels));
      await until(() => has(`${view(ids.hotels)} [data-agent-actions] button`), "the approval in the tab", 60);
      await shot("approval-wide");
      await page((css) => [...document.querySelectorAll<HTMLElement>(css)].find((node) => /^(Approve|Allow)/.test(node.innerText))!.click(), `${view(ids.hotels)} [data-agent-actions] button`);
      await until(() => idle(chatOf), "the approved command done", 60);
      await shown(ids.hotels, "It finished");
      reword(own(hotels), [["RUN ", "Check the list once more, please."]]);
      return true;
    });

    await step("keptAfterReloadAndPerChat", async () => {
      const before = { tabs: await tabs(), selected: await selected(), titles: await text('[role="tablist"]') };
      await openChat(chat);
      await until(async () => (await tabs()).length === before.tabs.length, "the tabs after a reload", 20);
      expect(await selected() === before.selected && await text('[role="tablist"]') === before.titles, "another tab, or other names, after the reload");
      const other = await call<string>("dashboard:createChat", { key: KEY });
      await app.exchange(other, "hello from another chat");
      await until(() => has(`a[href="/chat/${other}"]`), "the other chat listed", 20);
      await page((css) => document.querySelector<HTMLElement>(css)!.click(), `a[href="/chat/${other}"]`);
      await until(() => page((path) => location.pathname === path, `/chat/${other}`), "the other chat", 20);
      await sleep(600);
      expect((await tabs()).length === 0, "another chat has this chat's agents");
      await page((css) => document.querySelector<HTMLElement>(css)!.click(), `a[href="/chat/${chat}"]`);
      await until(async () => (await tabs()).length === before.tabs.length && await selected() === before.selected, "the tabs back with their chat", 20);
      return before.tabs.length;
    });

    await step("loadsWithoutAJump", async () => {
      await click(tab(ids.tracked));
      await browser.send("Network.enable");
      const latency = (ms: number) => browser.send("Network.emulateNetworkConditions", { offline: false, latency: ms, downloadThroughput: -1, uploadThroughput: -1 });
      await latency(400);
      await js(`window.__card = []; window.__watch = setInterval(() => { const surface = document.querySelector('[data-surface="agent"]'); const card = surface?.lastElementChild?.lastElementChild?.getBoundingClientRect(); if (card) __card.push([surface.hasAttribute("aria-busy"), Math.round(card.top), Math.round(card.height)].join()); }, 16), true`);
      let seen: string[] = [];
      try {
        await click(tab(ids.failed));
        await shown(ids.failed, "closed for maintenance");
      } finally {
        await latency(0);
        seen = await js<string[]>(`clearInterval(__watch), [...new Set(__card)]`);
      }
      expect(seen.some((item) => item.startsWith("true")) && seen.some((item) => item.startsWith("false")), `the tab was not seen loading and loaded: ${seen.join(" | ")}`);
      expect(new Set(seen.map((item) => item.split(",").slice(1).join())).size === 1, `the card moved: ${seen.join(" | ")}`);
      return seen;
    });

    await step("modifiedClicksStayLinks", async () => {
      const count = (await pages()).length;
      const open = await tabs();
      await click(row(hotels), { scroll: true, modifiers: process.platform === "darwin" ? 4 : 2 });
      await until(async () => (await pages()).length === count + 1, "a new browser tab from Cmd or Ctrl+click", 15).catch(async (error) => { throw new Error(`${error.message}; the pages: ${(await pages()).map((page) => page.url).join(" ")}`); });
      await click(row(tracked), { scroll: true, button: "middle" });
      await until(async () => (await pages()).length === count + 2, "a new browser tab from a middle click", 15);
      await until(async () => (await pages()).filter((page) => page.url.includes(`/chat/${task(hotels).conversationId}`) || page.url.includes("/board?")).length === 2, "their addresses", 15);
      const urls = (await pages()).map((page) => new URL(page.url).pathname);
      for (const page of await pages()) if (!page.url.endsWith(where)) await fetch(`http://127.0.0.1:${browser.port}/json/close/${page.id}`);
      expect(JSON.stringify(await tabs()) === JSON.stringify(open), "a modified click changed the panel");
      await stay();
      return urls;
    });

    await step("keyboardOpensClosesAndGivesFocusBack", async () => {
      await reach(row(hotels));
      await page((css) => document.querySelector<HTMLElement>(css)!.focus({ preventScroll: true }), row(hotels));
      await press("Enter");
      await until(async () => await js(`document.activeElement?.dataset.panelTab`) === ids.hotels, "Enter on a row to focus its tab", 10);
      await press("ArrowRight");
      const next = await selected();
      expect(next !== ids.hotels && await js(`document.activeElement?.dataset.panelTab`) === next, "the arrow key did not move along the tabs");
      await press("Escape");
      await until(async () => await js(`document.activeElement?.dataset.agent`) === hotels, "Escape to give focus back to the row", 10);
      await press("Enter");
      await until(async () => await js(`document.activeElement?.dataset.panelTab`) === ids.hotels, "the tab again", 10);
      const count = (await tabs()).length;
      await press("Delete");
      expect((await tabs()).length === count - 1, "Delete did not close the tab");
      return { next };
    });

    await step("workAndFilesOpenTheTaskHere", async () => {
      await click("[data-panel-add]");
      await click('[data-menu-surface="work"]');
      await until(() => has('[data-surface="work"] li'), "the work listed", 20);
      if (!await has(`[data-surface="work"] [data-agent-link="${ids.tracked}"]`)) await js(`[...document.querySelectorAll('[data-surface="work"] li')].find((item) => item.innerText.includes("Check the train times")).querySelector("button").click(), true`);
      await click(`[data-surface="work"] [data-agent-link="${ids.tracked}"]`, { scroll: true });
      await shown(ids.tracked, "08:39");
      await click("[data-panel-add]");
      await click('[data-menu-surface="files"]');
      await until(() => js<boolean>(`[...document.querySelectorAll('[data-surface="files"] button')].some((node) => node.innerText.includes("day-plan.md"))`), "the file listed", 20);
      await js(`[...document.querySelectorAll('[data-surface="files"] button')].find((node) => node.innerText.includes("day-plan.md")).click(), true`);
      await click(`[data-surface="files"] [data-agent-link="${ids.tracked}"]`);
      await until(async () => await selected() === ids.tracked, "the file's task in the panel", 20);
      await stay();
      return await selected();
    });

    await step("goneAndBounded", async () => {
      // A tab kept for an agent deleted since, and more tabs than a chat keeps.
      await page((id) => {
        const all = JSON.parse(localStorage.getItem("perry.panel")!);
        const gone = Array.from({ length: 12 }, (_, i) => `task:0123456789abcdefghjkmnpq${String(i).padStart(2, "0")}`);
        Object.assign(all[id].value, { tabs: gone, active: gone[0], agents: Object.fromEntries(gone.map((tab, i) => [tab, { title: `Deleted agent ${i + 1}` }])) });
        localStorage.setItem("perry.panel", JSON.stringify(all));
      }, chat);
      await openChat(chat);
      await until(() => js<boolean>(`Boolean(document.querySelector('[data-agent-gone]'))`), "the missing agent said so", 20);
      await shot("deleted");
      await click(row(hotels), { scroll: true });
      await shown(ids.hotels, "Casa Amarela");
      const kept = await tabs();
      expect(kept.length === 12 && kept.at(-1) === ids.hotels, `${kept.length} tabs`);
      const inSight = await page((css) => {
        const [bar, box] = ['[role="tablist"][aria-label="Chat panel"]', css].map((item) => document.querySelector(item)!.getBoundingClientRect());
        return box.left >= bar.left - 1 && box.right <= bar.right + 1;
      }, tab(ids.hotels));
      expect(inSight, "the tab opened is out of sight");
      await page((id) => {
        const all = JSON.parse(localStorage.getItem("perry.panel")!);
        delete all[id];
        localStorage.setItem("perry.panel", JSON.stringify(all));
      }, chat);
      return kept.length;
    });

    await step("narrowWindows", async () => {
      await openChat(chat);
      await size(900, 800);
      await click(row(hotels), { scroll: true });
      await shown(ids.hotels, "Casa Amarela");
      const overlay = await js(`document.querySelector('[data-chat-panel]').dataset.panelMode`);
      expect(overlay === "overlay", `the panel is ${overlay}, not over the chat`);
      await shot("finished-overlay");
      await press("Escape");
      await size(390, 844, true);
      await openChat(chat);
      for (const [name, id, words] of [["finished", hotels, "Casa Amarela"], ["failed", failed, "closed for maintenance"]] as const) {
        await click(row(id), { scroll: true });
        await shown(`task:${id}`, words);
        await shot(`${name}-narrow`);
        await theme("dark");
        await shot(`${name}-narrow-dark`);
        await theme("light");
        const wide = await js<number>(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
        expect(wide <= 0, `the page scrolls sideways by ${wide}`);
        await js(`document.querySelector('[aria-label="Close panel"]').click(), true`);
        await until(() => js<boolean>(`!document.querySelector('[data-chat-panel]')`), "the sheet closed", 10);
      }
      await startTurn("When is the last ferry back?", "An agent is reading the timetable.");
      await openChat(chat);
      await tell([{ id: "sub-ferry", title: "Check the ferry to Cacilhas", prompt: "When does the last ferry back from Cacilhas leave on a Saturday?", status: "running", text: "Reading the Saturday timetable." }], [span("f1", "sub-ferry", "webSearch", "Cacilhas ferry last departure Saturday", "running", Date.now())]);
      const ferry = sub("sub-ferry");
      await click(row(ferry), { scroll: true });
      await shown(`agent:${ferry}`, "Working for");
      await shot("working-narrow");
      await theme("dark");
      await shot("working-narrow-dark");
      await theme("light");
      await size(1440, 900);
      return { overlay };
    });

    await step("retryStartsItAgain", async () => {
      await call("dashboard:stopChat", { key: KEY, id: chat });
      await until(() => idle(chat), "the long turn stopped", 60);
      await openChat(chat);
      await click(row(failed), { scroll: true });
      await shown(ids.failed, "Retry");
      await page((css) => [...document.querySelectorAll<HTMLElement>(css)].find((node) => node.innerText.trim() === "Retry")!.click(), `${view(ids.failed)} [data-agent-error] button`);
      await until(() => task(failed).status === "done", "the retried task done", 90);
      await shown(ids.failed, "Completed in");
      await until(async () => !await has(`${view(ids.failed)} [data-agent-error]`), "the failure gone", 20);
      await stay();
      return task(failed).result?.slice(0, 200);
    });

    await step("failedFollowUpSaysSo", async () => {
      // The task stays done, and there is no reply to carry the error.
      await call("dashboard:sendChat", { key: KEY, id: task(hotels).conversationId, text: "REJECT this one" });
      await until(() => idle(task(hotels).conversationId), "the follow-up failed", 60);
      await click(row(hotels), { scroll: true });
      await until(() => has(`${view(ids.hotels)} [data-turn-error-code]`), "why the follow-up failed", 20);
      expect(await page((css) => document.querySelectorAll(css).length, `${view(ids.hotels)} [data-turn-error-code]`) === 1, "the error is said more than once");
      return task(hotels).status;
    });

    await step("updatesStayWithTheirTask", async () => {
      // The stopped task's own chat says the update in the owner's words. A message of theirs before it, in the same turn,
      // has no Retry: going back to it would remove the update, and the server refuses to.
      const stopped = task(working).conversationId as string;
      const kept = () => app.rows("agentMessages").filter((item) => item.threadId === own(working));
      const [first, update] = kept().filter((item) => item.message.role === "user").sort((a, b) => a.order - b.order);
      // The update's own prompt starts with the brief too, so only the first is put in plain words.
      patch("agentMessages", first._id, (doc) => { doc.text = doc.message.content = "Start with the shoes."; });
      expect(update?.text.includes("Add a rain jacket") && first.runId === update.runId && first.order < update.order, "the message and the update are not of one turn");
      await browser.send("Page.navigate", { url: `${BASE}/chat/${stopped}` });
      await until(async () => (await text("#content")).includes("Start with the shoes."), "the message before the update", 30);
      await until(async () => (await text("#content")).includes("Add a rain jacket"), "the update in the task's own chat", 30);
      await until(async () => (await text("#content")).includes("Stopped"), "that it was stopped", 20);
      const words = await text("#content");
      expect(!words.includes("Retry") && !/set_plan|Original task brief/.test(words), `a way back past the update, or its brief: ${words.slice(0, 600)}`);
      const count = kept().length;
      const refused = await call("dashboard:rewindChat", { key: KEY, id: stopped, messageId: first._id, requestId: "back-past-the-update" }).then(() => "", String);
      expect(refused.includes("remove an update") && kept().length === count, `going back past the update: ${refused || "allowed"}, ${kept().length} of ${count} messages left`);
      // With nothing to run it, a task's updates wait in its queue: one edited there changes in the briefs of those after it too.
      app.stop(runner);
      const packing = await call<string>("tasks:queue", { title: "Pack the day bag", origin: chat, prompt: "List what goes in the day bag." });
      const queued = () => task(packing).conversationId ? app.turnsOf(task(packing).conversationId).filter((item) => item.status === "queued" && !item.preparing) : [];
      await until(() => queued().length === 1, "the task's turn waiting", 60);
      // A task that read something from outside marks its updates (tasks.steerTask), and an edit leaves the mark.
      patch("tasks", packing, (doc) => { doc.outsideAt = Date.now(); });
      for (const [index, update] of ["Pack light", "Pack light for rain"].entries()) await call("tasks:steerFromDashboard", { key: KEY, id: packing, text: update, requestId: `update-${index}-request` });
      const [edited, after] = task(packing).steering.map((item: { deliveryId: string }) => item.deliveryId);
      const marks = () => [edited, after].map((id) => queued().find((item) => item._id === id)!.outsideAt as number | undefined);
      const marked = marks();
      expect(marked.every(Boolean), "the updates are not marked");
      expect(await call("queue:edit", { key: KEY, conversationId: task(packing).conversationId, id: edited, text: "Pack for sun" }), "the update was not edited");
      expect(marks().join() === marked.join(), "the edit changed the marks");
      const brief = (id: string) => queued().find((item) => item._id === id)!.prompt as string;
      expect(task(packing).steering.map((item: { text: string }) => item.text).join("|") === "Pack for sun|Pack light for rain", "the task's updates are not the edited ones");
      expect(brief(edited).includes("Original task brief") && brief(edited).includes("Pack for sun") && !brief(edited).includes("Pack light"), "the edited update lost its brief or kept its old words");
      expect(brief(after).includes("\n- Pack for sun\n") && !brief(after).includes("\n- Pack light\n") && brief(after).includes("Pack light for rain"), "the update after it lists the old words");
      return true;
    });
    check("noPageErrors", browser.errors.length === 0, browser.errors.slice(0, 5));
  }
} catch (error) {
  check("completed", false, String(error instanceof Error ? error.stack : error).slice(0, 1500));
} finally {
  const passed = await app.finish({ label: LABEL });
  rmSync(world, { recursive: true, force: true });
  process.exitCode = passed ? 0 : 1;
}
