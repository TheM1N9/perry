/**
 * The agents a chat launches, each a row of its own in the chat (T3 Code's subagent row), end to end: one throwaway
 * Perry (temporary home, spare port, the real runner driving the fake Grok agent) and the dashboard in headless Chrome.
 * No model is called. See README.md.
 *   pnpm build && bun artifacts/chat-agent-cards/run.ts <outDir> [--phone]
 * --phone: once the dashboard's checks are done, a new turn launches one more agent and Perry stays up for a phone:
 * <outDir>/phone-pair.json has the perry://pair link to open in the app, and the run ends when <outDir>/phone-done exists.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";

const PHONE = process.argv.includes("--phone");
const OUT = resolve(process.argv.slice(2).find((arg) => !arg.startsWith("--")) ?? join(REPO, "node_modules", ".cache", "chat-agent-cards"));
mkdirSync(OUT, { recursive: true });

const world = mkdtempSync(join(tmpdir(), "chat-agent-cards-world-"));
const [bin, acp, home] = ["bin", "acp", "home"].map((dir) => join(world, dir));
for (const dir of [bin, acp, home, join(home, ".codex"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
writeFileSync(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
chmodSync(join(bin, "grok"), 0o755);
writeFileSync(join(acp, "grok-signed-in"), "yes");

const app = await perry({
  name: "chat-agent-cards", outDir: OUT, engine: "grok", host: "127.0.0.1",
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

let browser: Awaited<ReturnType<typeof app.openBrowser>>;
const js = <T = unknown>(expression: string) => browser.evaluate(expression) as Promise<T>;
const page = async <T, A extends unknown[]>(run: (...args: A) => T, ...args: A): Promise<Awaited<T>> => {
  const { result: { objectId } } = await browser.send("Runtime.evaluate", { expression: "globalThis" });
  const answer = await browser.send("Runtime.callFunctionOn", { objectId, functionDeclaration: String(run), arguments: args.map((value) => ({ value })), awaitPromise: true, returnByValue: true });
  if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text);
  return answer.result.value;
};
const shot = async (name: string) => {
  await sleep(500);
  const image = await browser.send("Page.captureScreenshot", { format: "png" }) as { data: string };
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(image.data, "base64"));
};
const step = async (name: string, run: () => Promise<unknown>) => {
  try { check(name, true, await run()); }
  catch (error) {
    check(name, false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1500));
    try { await shot(`FAILED-${name}`); } catch { /* the browser may be what failed */ }
  }
};
const expect = (ok: unknown, what: string) => { if (!ok) throw new Error(what); };
const size = async (width: number, height = 900, mobile = false) => { await browser.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile }); await sleep(500); };
const media = async (scheme: "light" | "dark", reduced = false) => {
  await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }, { name: "prefers-reduced-motion", value: reduced ? "reduce" : "no-preference" }] });
  await sleep(300);
};
const openChat = async (id: string) => {
  await browser.send("Page.navigate", { url: `${BASE}/chat/${id}` });
  await until(() => page((path) => location.pathname === path && Boolean(document.querySelector("#composer")) && !document.querySelector("[data-skeleton]"), `/chat/${id}`), `chat ${id} open`, 30);
  await sleep(800);
};
/** Every agent row in the chat (not the panel): what a person sees of each. */
const rows = () => page(() => [...document.querySelectorAll<HTMLElement>("#content [data-agent-row]")].map((row) => {
  const link = row.querySelector<HTMLElement>("[data-agent]")!;
  const box = link.getBoundingClientRect();
  const dot = row.querySelector<HTMLElement>("[data-agent-dot]")!;
  return {
    id: link.dataset.agent!, text: link.innerText.replace(/\s+/g, " ").trim(), label: link.getAttribute("aria-label") ?? "", dot: dot.dataset.agentDot!,
    dotColor: getComputedStyle(dot).backgroundColor, dotAnimation: getComputedStyle(dot).animationName,
    visible: box.width > 0 && box.height > 0, inFold: Boolean(row.closest("[data-work-steps]")), height: Math.round(box.height),
  };
}));
const row = async (title: string) => (await rows()).find((item) => item.text.startsWith(title));
/** Scroll a row into the middle of the chat, as a reader would. */
const reach = (id: string) => page((agent) => document.querySelector(`#content [data-agent="${agent}"]`)?.scrollIntoView({ block: "center" }), id).then(() => sleep(400));

try {
  app.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
  app.start("runner");
  await until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "the runner with Grok signed in", 120);
  await call("dashboard:skipOnboarding", { key: KEY });
  const token = (JSON.parse(readFileSync(join(app.home, "runner.json"), "utf8")) as { token: string }).token;
  const task = (id: string) => app.rows("tasks").find((item) => item._id === id)!;

  const chat = await call<string>("dashboard:createChat", { key: KEY });
  await call("dashboard:renameChat", { key: KEY, id: chat, title: "Phone app finish" });
  // Turn 1: Perry starts two background agents, each in a chat of its own; one finishes, one fails.
  await app.exchange(chat, `TOOLS ${JSON.stringify([
    ["queue_task", { title: "Check the share sheet", prompt: "RESULT The share sheet opens and sends photos, links and files." }],
    ["queue_task", { title: "Publish the TestFlight build", prompt: "FINISH failed The signing certificate has expired." }],
  ])}`);
  const [done, failed] = ["Check the share sheet", "Publish the TestFlight build"].map((title) => app.rows("tasks").find((item) => item.title === title)!._id);
  for (const [id, status] of [[done, "done"], [failed, "failed"]] as const) await until(() => task(id).status === status, `"${task(id).title}" ${status}`, 120);
  await until(async () => [done, failed].every((id) => app.rows("taskHandoffs").some((item) => item.taskId === id && item.state === "answered")) && !(await app.getChat(chat)).isRunning, "the outcomes told in the chat", 120);

  // Turn 2, still going: the engine launches two sub-agents of its own, told to Perry as the runner tells them, between
  // a step taken before them and one after.
  await call("dashboard:sendChat", { key: KEY, id: chat, text: `LINGER 900 ${JSON.stringify("Two agents are on it: the media viewer and the meeting notes.")}` });
  await until(() => app.turnsOf(chat).some((item) => item.status === "running"), "the long turn running", 60);
  const turn = app.turnsOf(chat).find((item) => item.status === "running")!._id as string;
  const tell = (agents: object[], spans: object[] = []) => call("codex:traceTurn", { token, id: turn, agents, spans });
  const own = (callId: string, name: string, at: number) => ({ callId, kind: "command", name, status: "ok", startedAt: at, durationMs: 800 });
  await tell([], [own("before", "git status", Date.now() - 3000)]);
  await tell([
    { id: "sub-media", title: "Phone app media viewer", prompt: "Build the phone app's media viewer.", status: "running" },
    { id: "sub-notes", title: "Meeting notes speakers", prompt: "Name each speaker in meeting notes.", status: "running" },
  ]);
  await sleep(1500);
  await tell([], [own("after", "pnpm exec tsc --noEmit", Date.now())]);
  const sub = (id: string) => app.rows("conversations").find((item) => item.providerAgent?.id === id)!._id as string;
  const [media_, notes] = [sub("sub-media"), sub("sub-notes")];

  browser = await app.openBrowser();
  await size(1280);
  await media("light");
  await openChat(chat);

  await step("everyAgentIsARowInTheChat", async () => {
    await until(async () => (await rows()).length === 4, "four agent rows", 30);
    const all = await rows();
    // Once each, in the chat flow, never inside a fold of steps, and on screen without opening anything.
    expect(new Set(all.map((item) => item.id)).size === 4, `a row twice: ${JSON.stringify(all)}`);
    expect(all.every((item) => item.visible && !item.inFold), `a row hidden or folded: ${JSON.stringify(all)}`);
    return all.map(({ text, dot }) => ({ text, dot }));
  });

  await step("eachRowReadsLikeT3s", async () => {
    const want: Array<[string, string, string]> = [
      ["Check the share sheet", "Completed", "done"], ["Publish the TestFlight build", "Failed", "failed"],
      ["Phone app media viewer", "Running", "working"], ["Meeting notes speakers", "Running", "working"],
    ];
    const seen = [];
    for (const [title, word, tone] of want) {
      const item = await row(title);
      expect(item, `no row for ${title}`);
      // Title, then the state's word, then the time: nothing else on the row (what it said is in the panel).
      expect(new RegExp(`^${title} ${word} (<1s|\\d+s|\\d+m \\d+s)$`).test(item!.text), `${title}: "${item!.text}"`);
      expect(item!.dot === tone, `${title}: dot ${item!.dot}, wanted ${tone}`);
      expect(new RegExp(`^Open Grok Build agent: ${title}, ${word.toLowerCase()}, \\d+ (second|minute)`).test(item!.label), `${title}: label "${item!.label}"`);
      seen.push({ title, text: item!.text, label: item!.label, dotColor: item!.dotColor, height: item!.height });
    }
    return seen;
  });

  await step("rowsSitWhereTheyWereLaunched", async () => {
    // The live turn's timeline: the step before the agents, the two agents, then the step after.
    const order = await page(() => {
      const timelines = [...document.querySelectorAll("#content [data-work-timeline]")];
      const live = timelines.at(-1)!;
      return [...live.children].map((child) => child.matches("[data-agent-row]") ? `agent:${child.querySelector<HTMLElement>("[data-agent]")!.innerText.split("\n")[0]}` : child.querySelector("[data-commentary]") ? "words" : "steps");
    });
    expect(JSON.stringify(order) === JSON.stringify(["steps", "agent:Phone app media viewer", "agent:Meeting notes speakers", "steps"]), JSON.stringify(order));
    return order;
  });

  await step("theTimeRunsOnOneClock", async () => {
    const before = (await row("Phone app media viewer"))!;
    await sleep(2200);
    const after = (await row("Phone app media viewer"))!;
    const finished = [(await row("Check the share sheet"))!.text, (await row("Check the share sheet"))!.text];
    expect(before.text !== after.text && before.label !== after.label, `${before.text} → ${after.text}`);
    return { before: before.text, after: after.text, label: after.label, finishedStill: finished[0] === finished[1] };
  });

  await step("runningDotPulsesUnlessReducedMotion", async () => {
    const moving = (await row("Phone app media viewer"))!.dotAnimation;
    await media("light", true);
    const still = (await row("Phone app media viewer"))!.dotAnimation;
    await media("light");
    expect(moving !== "none" && still === "none", `${moving} / ${still}`);
    return { moving, still };
  });

  await step("photographedRunning", async () => {
    await reach(media_);
    await shot("running-light-wide");
    await media("dark");
    await shot("running-dark-wide");
    await size(390, 844, true);
    await reach(media_);
    await shot("running-dark-390");
    await media("light");
    await shot("running-light-390");
    await size(1280);
    return true;
  });

  await step("rowOpensTheAgentInThePanel", async () => {
    await reach(media_);
    const point = await page((agent) => { const box = document.querySelector(`#content [data-agent="${agent}"]`)!.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; }, media_);
    await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    for (const type of ["mousePressed", "mouseReleased"]) await browser.send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
    await until(() => js<boolean>(`document.querySelector('[data-panel-tab][aria-selected="true"]')?.dataset.panelTab === "agent:${media_}"`), "the agent's tab in the panel", 20);
    const path = await js<string>("location.pathname");
    expect(path === `/chat/${chat}`, `the page went to ${path}`);
    await shot("opened-in-panel");
    await browser.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await sleep(500);
    return path;
  });

  await step("oneFinishedOneStopped", async () => {
    await tell([{ id: "sub-notes", status: "done", text: "Each speaker is named." }, { id: "sub-media", status: "cancelled" }]);
    await until(async () => (await row("Meeting notes speakers"))?.dot === "done" && (await row("Phone app media viewer"))?.dot === "stopped", "the sub-agents ended", 20);
    const ended = [(await row("Meeting notes speakers"))!, (await row("Phone app media viewer"))!];
    expect(/ Completed /.test(` ${ended[0]!.text} `) && / Stopped /.test(` ${ended[1]!.text} `), JSON.stringify(ended.map((item) => item.text)));
    await reach(media_);
    await shot("ended-light-wide");
    return ended.map(({ text, dot, label }) => ({ text, dot, label }));
  });

  await step("theRowsStayAfterTheTurnAndAReload", async () => {
    await call("dashboard:stopChat", { key: KEY, id: chat });
    await until(async () => !(await app.getChat(chat)).isRunning, "the turn stopped", 60);
    await browser.send("Page.reload", {});
    await openChat(chat);
    await until(async () => (await rows()).length === 4, "four rows after the reload", 30);
    const all = await rows();
    expect(all.every((item) => item.visible && !item.inFold), JSON.stringify(all));
    await reach(media_);
    await shot("after-reload-light-wide");
    await media("dark");
    await shot("after-reload-dark-wide");
    await size(390, 844, true);
    await reach(failed);
    await shot("after-reload-dark-390");
    await media("light");
    await shot("after-reload-light-390");
    await size(1280);
    return all.map(({ text, dot }) => ({ text, dot }));
  });

  check("noPageErrors", browser.errors.length === 0, browser.errors.slice(0, 5));

  if (PHONE) {
    // One agent running, beside the ended ones, for the phone to show; then Perry waits for the phone.
    await call("dashboard:sendChat", { key: KEY, id: chat, text: `LINGER 900 ${JSON.stringify("One more: the Android share sheet.")}` });
    await until(() => app.turnsOf(chat).some((item) => item.status === "running"), "the phone's turn running", 60);
    const phoneTurn = app.turnsOf(chat).find((item) => item.status === "running")!._id as string;
    await call("codex:traceTurn", { token, id: phoneTurn, spans: [], agents: [{ id: "sub-android", title: "Android share sheet", prompt: "Check the share sheet on Android.", status: "running" }] });
    const pairing = await call<{ code: string; serverId: string; name: string }>("devices:pairStart", { key: KEY });
    const query = new URLSearchParams({ v: "1", c: pairing.code.replace("-", ""), u: BASE, s: pairing.serverId, n: "chat-agent-cards" });
    writeFileSync(join(OUT, "phone-pair.json"), JSON.stringify({ link: `perry://pair?${query}`, chat }, null, 2));
    console.log(`phone: open ${join(OUT, "phone-pair.json")}; touch ${join(OUT, "phone-done")} when done`);
    await until(() => existsSync(join(OUT, "phone-done")), "the phone check", 1800);
    rmSync(join(OUT, "phone-done"), { force: true });
    rmSync(join(OUT, "phone-pair.json"), { force: true });
  }
  app.notes.chat = chat;
  app.notes.agents = { done, failed, media: media_, notes };
} catch (error) {
  check("completed", false, String(error instanceof Error ? error.stack : error).slice(0, 1500));
} finally {
  const passed = await app.finish();
  rmSync(world, { recursive: true, force: true });
  process.exitCode = passed ? 0 : 1;
}
