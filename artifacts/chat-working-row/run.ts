/**
 * The reply's working row, end to end: a throwaway production Perry (the real runner driving the fake Grok agent, one
 * reply at a time), the dashboard in headless Chrome, and each stage a sent message goes through, photographed in
 * light and dark, at 1280px and 390px. See README.md and failure-cases.md.
 *   pnpm build && bun artifacts/chat-working-row/run.ts <outDir> [--label before|after]
 * `--label before` (on a build of the code before) only photographs; the checks are for the code after.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";

const argv = process.argv.slice(2);
const flag = (name: string) => { const at = argv.indexOf(name); return at >= 0 ? argv.splice(at, 2)[1] : undefined; };
const LABEL = flag("--label") ?? "after";
const AFTER = LABEL === "after";
const OUT = resolve(argv[0] ?? join(REPO, "node_modules", ".cache", "chat-working-row", LABEL));
mkdirSync(OUT, { recursive: true });

// The runner's world: only the fake Grok agent. `slow-session` in its home makes it take 8 s to start a session, so
// "Connecting to Grok" stays long enough to photograph and to time the header across the turn's start.
const world = mkdtempSync(join(tmpdir(), "chat-working-row-"));
const [bin, acp, home] = ["bin", "acp", "home"].map((dir) => join(world, dir));
for (const dir of [bin, acp, home, join(home, ".codex"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
const SLOW = join(acp, "slow-session");
writeFileSync(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
chmodSync(join(bin, "grok"), 0o755);
writeFileSync(join(acp, "grok-signed-in"), "yes");

const app = await perry({
  name: "chat-working-row", outDir: OUT, engine: "grok", host: "127.0.0.1",
  runnerEnv: () => ({
    PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: home, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
    FAKE_ACP_HOME: acp, FAKE_ACP_LOGIN_MS: "300", PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, PERRY_NPM_REGISTRY: "http://127.0.0.1:9", NO_COLOR: "1",
    PERRY_MAX_TURNS: "1",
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
const before: Record<string, unknown> = {};
const results: Record<string, unknown> = { label: LABEL, ...(AFTER ? {} : { before }) };

let browser: Awaited<ReturnType<typeof app.openBrowser>>;
const js = <T = unknown>(expression: string, timeoutMs?: number) => browser.evaluate(expression, timeoutMs) as Promise<T>;
const press = async (key: "Enter" | "Backspace") => {
  const code = key, keyCode = key === "Enter" ? 13 : 8;
  await browser.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: keyCode, ...(key === "Enter" ? { text: "\r" } : {}) });
  await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode });
};
const send = async (text: string) => {
  await until(() => js<boolean>(`Boolean(document.querySelector('#composer[contenteditable="true"]'))`), "the composer", 30);
  await js(`(() => { const box = document.querySelector('#composer'); box.focus(); const range = document.createRange(); range.selectNodeContents(box); getSelection().removeAllRanges(); getSelection().addRange(range); return true; })()`);
  await press("Backspace");
  await browser.send("Input.insertText", { text });
  await press("Enter");
};
const openChat = async (id: string) => {
  await browser.send("Page.navigate", { url: `${BASE}/chat/${id}` });
  await until(() => js<boolean>(`location.pathname === "/chat/${id}" && Boolean(document.querySelector('#composer')) && !document.querySelector('[data-skeleton]')`), `chat ${id} open`, 30);
};
const newChat = async (title: string) => {
  const id = await call<string>("dashboard:createChat", { key: KEY });
  await call("dashboard:renameChat", { key: KEY, id, title });
  return id;
};

// Light and dark, wide and a phone's width.
const VARIANTS = [
  { name: "desktop-light", width: 1280, height: 800, mobile: false, scheme: "light" },
  { name: "desktop-dark", width: 1280, height: 800, mobile: false, scheme: "dark" },
  { name: "phone-light", width: 390, height: 844, mobile: true, scheme: "light" },
  { name: "phone-dark", width: 390, height: 844, mobile: true, scheme: "dark" },
] as const;
type Variant = typeof VARIANTS[number];
const look = async (variant: Variant) => {
  await browser.send("Emulation.setDeviceMetricsOverride", { width: variant.width, height: variant.height, deviceScaleFactor: 1, mobile: variant.mobile });
  await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: variant.scheme }] });
  await sleep(350);
  await js(`(() => { const s = document.getElementById('content'); if (s) s.scrollTop = s.scrollHeight; return true; })()`);
  await sleep(150);
};
const overflow: Record<string, number> = {};
/** The page as it is now, in each look asked for, then back to the first. */
async function photograph(state: string, variants: readonly Variant[] = VARIANTS) {
  for (const variant of variants) {
    await look(variant);
    const image = await browser.send("Page.captureScreenshot", { format: "png" }) as { data: string };
    writeFileSync(join(OUT, `${state}-${variant.name}.png`), Buffer.from(image.data, "base64"));
    if (variant.mobile) overflow[`${state}-${variant.name}`] = await js<number>(`Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, (() => { const s = document.getElementById('content'); return s ? s.scrollWidth - s.clientWidth : 0; })())`);
  }
  await look(VARIANTS[0]);
}
const ONE = [VARIANTS[0]] as const;

/** What the chat says about the reply and the message it is for, now. */
const observe = (prompt: string) => js<{
  header?: string; stage?: string; stageText?: string; liveStatuses: number; promptMarker?: string; promptMarkerText?: string; sentMarkers: number;
  icon?: string; reply: boolean;
}>(`(() => {
  const reply = document.querySelector('[data-live-reply], [data-role="assistant"][data-thinking], [data-role="assistant"][data-streaming]');
  const header = reply?.querySelector('[data-work] > p');
  const stage = reply?.querySelector('[data-reply-stage]');
  const row = [...document.querySelectorAll('[data-role="user"]')].filter((el) => el.innerText.includes(${JSON.stringify(prompt)})).at(-1);
  const marker = row?.querySelector('[data-message-delivery]');
  return {
    header: header?.innerText.trim(), stage: stage?.getAttribute('data-reply-stage') ?? undefined, stageText: stage?.innerText.trim(),
    liveStatuses: reply ? reply.querySelectorAll('[role="status"]').length + (marker ? 1 : 0) : 0,
    promptMarker: marker?.getAttribute('data-message-delivery') ?? undefined, promptMarkerText: marker?.innerText.trim(),
    sentMarkers: document.querySelectorAll('[data-message-delivery="sent"]').length,
    icon: stage?.querySelector('[data-provider]')?.getAttribute('data-provider') ?? undefined, reply: Boolean(reply),
  };
})()`);
const seconds = (header?: string) => header === undefined ? NaN : /<1s/.test(header) ? 0 : Number(header.match(/(\d+)m (\d+)s/)?.slice(1).reduce((m, s) => Number(m) * 60 + Number(s), 0) ?? header.match(/(\d+)s/)?.[1] ?? NaN);
/** One stage, as the code after says it: in the reply's row, with the header, and nothing under the bubble. */
function stageCheck(name: string, seen: Awaited<ReturnType<typeof observe>>, stage: string, text: RegExp, header = /^Working for (<1s|\d+s)$/) {
  if (!AFTER) { before[name] = seen; return; }
  check(name, seen.stage === stage && text.test(seen.stageText ?? "") && header.test(seen.header ?? "") && !seen.promptMarker && seen.liveStatuses === 1 && seen.icon === "grok", seen);
}

try {
  app.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
  app.start("runner");
  await until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "the runner with Grok signed in", 120);
  await call("dashboard:skipOnboarding", { key: KEY });
  browser = await app.openBrowser();
  // The star prompt after the fifth send would cover the photographs.
  await js(`localStorage.setItem("perry.starPrompts", "1000"), true`);

  // 1. Sending: the page has the message, the server has not answered yet (its answer is held back).
  const sendingChat = await newChat("Sending");
  await openChat(sendingChat);
  const held: string[] = [];
  const off = browser.on("Fetch.requestPaused", (event: { requestId: string; request: { postData?: string } }) => {
    if (event.request.postData?.includes('"dashboard:sendChat"')) held.push(event.requestId);
    else void browser.send("Fetch.continueRequest", { requestId: event.requestId }).catch(() => {});
  });
  await browser.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/backend/call*", requestStage: "Request" }] });
  try {
    await send("Hello, are you there?");
    await until(() => held.length > 0, "the send held back", 20);
    await sleep(1200);
    stageCheck("sendingInTheRow", await observe("Hello, are you there?"), "sending", /^Sending…$/);
    await photograph("1-sending");
  } finally {
    for (const requestId of held) await browser.send("Fetch.continueRequest", { requestId }).catch(() => {});
    off();
    await browser.send("Fetch.disable");
  }
  await until(() => idle(sendingChat).then((done) => done && app.turnsOf(sendingChat).length > 0), "the first reply", 90);

  // 2. Connecting: the runner has the message and its engine takes 8 s to start. The header is sampled every 200 ms
  //    from the send to the first streamed words: it is one element throughout, and its seconds never go back.
  writeFileSync(SLOW, "yes");
  const connectChat = await newChat("Connecting");
  await openChat(connectChat);
  await js(`(() => { window.__samples = []; window.__sampler = setInterval(() => {
    const reply = document.querySelector('[data-live-reply]'); const header = reply?.querySelector('[data-work] > p');
    if (header && !window.__header) window.__header = header;
    __samples.push({ at: Date.now(), header: header?.innerText.trim(), same: !header || header === window.__header, stage: reply?.querySelector('[data-reply-stage]')?.getAttribute('data-reply-stage') ?? null, marker: [...document.querySelectorAll('[data-role="user"] [data-message-delivery]')].map((el) => el.getAttribute('data-message-delivery')).join(','), streaming: Boolean(document.querySelector('[data-role="assistant"][data-streaming]')) });
  }, 200); return true; })()`);
  const sentAt = Date.now();
  await send("What should I plan for tomorrow?");
  await until(() => app.turnsOf(connectChat).some((turn) => turn.status === "running"), "the runner to take it", 30);
  await until(() => js<boolean>(`Boolean(document.querySelector('[data-reply-stage="starting"], [data-message-delivery="starting"]'))`), "Connecting", 20);
  stageCheck("connectingInTheRow", await observe("What should I plan for tomorrow?"), "starting", /^Connecting to Grok Build$/);
  await photograph("2-connecting");
  if (AFTER) {
    // The shimmer moves, and stands still with reduced motion.
    const animation = () => js<string>(`getComputedStyle(document.querySelector('[data-reply-stage] .shimmer')).animationName`);
    const moving = await animation();
    await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await sleep(200);
    const still = await animation();
    await browser.send("Emulation.setEmulatedMedia", { features: [] });
    check("shimmerRespectsReducedMotion", moving !== "none" && still === "none", { moving, still });
  }
  rmSync(SLOW, { force: true });
  await until(() => js<boolean>(`Boolean(document.querySelector('[data-role="assistant"][data-streaming]'))`), "the reply's first words", 60);
  await sleep(1500);
  await photograph("3-working", ONE);
  const samples = await js<Array<{ at: number; header?: string; same: boolean; stage: string | null; marker: string; streaming: boolean }>>(`(() => { clearInterval(window.__sampler); const s = window.__samples; delete window.__samples; delete window.__header; return s; })()`);
  await until(() => idle(connectChat), "the connecting chat's reply", 90);
  const timed = samples.filter((sample) => sample.header !== undefined);
  const stages = samples.map((sample) => sample.stage ?? (sample.streaming ? "streaming" : "-")).filter((stage, index, all) => stage !== all[index - 1]);
  results.connecting = { stages, firstHeaderAfterMs: (timed[0]?.at ?? NaN) - sentAt, headers: timed.map((sample) => sample.header).filter((h, i, all) => h !== all[i - 1]), markers: [...new Set(samples.map((sample) => sample.marker))] };
  if (AFTER) {
    const values = timed.map((sample) => seconds(sample.header));
    check("rowFromTheMomentOfSending", timed.length > 0 && (timed[0]!.at - sentAt) < 1500, results.connecting);
    check("headerNeverJumps", timed.every((sample) => sample.same) && values.every((value, index) => index === 0 || value >= values[index - 1]!) && values.at(-1)! >= 8, { values: values.filter((v, i, all) => v !== all[i - 1]) });
    check("headerCarriesIntoTheSteps", stages.includes("starting") && stages.includes("streaming") && timed.some((sample) => sample.streaming), stages);
    check("nothingUnderTheBubbleMeanwhile", samples.every((sample) => sample.marker === ""), results.connecting);
  }

  // 3. Queued, then waiting for a free slot: another chat holds the computer's only slot.
  const busyChat = await newChat("Holding the only slot");
  const queuedChat = await newChat("Waiting its turn");
  await call("dashboard:sendChat", { key: KEY, id: busyChat, text: "LINGER 60" });
  try {
    await until(() => app.turnsOf(busyChat).some((turn) => turn.status === "running"), "the first chat running", 60);
    await openChat(queuedChat);
    await send("Hello after the queue");
    // Queued for under 1.5 s before it is said as a slot wait: photographed the moment it shows.
    for (let i = 0; i < 100 && !await js<boolean>(`Boolean(document.querySelector('[data-reply-stage="queued"], [data-message-delivery="queued"]'))`); i++) await sleep(50);
    const queued = await observe("Hello after the queue");
    const image = await browser.send("Page.captureScreenshot", { format: "png" }) as { data: string };
    writeFileSync(join(OUT, "4-queued-desktop-light.png"), Buffer.from(image.data, "base64"));
    stageCheck("queuedInTheRow", queued, "queued", /^Queued for Grok Build$/);
    await until(() => js<boolean>(`Boolean(document.querySelector('[data-step="waiting-for-slot"]'))`), "Waiting for a free slot", 30);
    await sleep(1200);
    const slot = await observe("Hello after the queue");
    if (AFTER) check("slotWaitInTheRow", slot.stage === "waiting-for-slot" && slot.stageText === "Waiting for a free slot" && /^Waiting for \d+s$/.test(slot.header ?? "") && !slot.promptMarker && slot.liveStatuses === 1, slot);
    else before.slot = slot;
    await photograph("5-free-slot");
  } finally {
    await call("dashboard:stopChat", { key: KEY, id: busyChat }).catch(() => {});
  }
  await until(() => js<boolean>(`/^Working for/.test(document.querySelector('[data-live-reply] [data-work] > p')?.innerText ?? '')`), "the queued chat starting", 60);
  const started = await js<string>(`document.querySelector('[data-live-reply] [data-work] > p').innerText`);
  if (AFTER) check("slotWaitNotCountedAfter", seconds(started) <= 3, started);
  await until(() => idle(queuedChat), "the queued chat's reply", 90);

  // 4. A reply running and a follow-up sent meanwhile: the follow-up keeps its own marker, the first message none.
  const followChat = await newChat("Follow-up");
  await openChat(followChat);
  await send("LINGER 25 \"Looking at the calendar now\"");
  await until(() => js<boolean>(`Boolean(document.querySelector('[data-role="assistant"][data-streaming]'))`), "the reply streaming", 60);
  await sleep(1500);
  await send("Also check the weather");
  await until(() => js<boolean>(`[...document.querySelectorAll('[data-role="user"], [data-queued]')].some((el) => el.innerText.includes('Also check the weather') && el.querySelector('[data-message-delivery]'))`), "the follow-up's marker", 30);
  await sleep(800);
  const follow = await js<{ followMarker?: string; followText?: string; inUpNext: boolean; firstMarker?: string; sentTo: number }>(`(() => {
    const rows = [...document.querySelectorAll('[data-role="user"], [data-queued]')];
    const follow = rows.find((el) => el.innerText.includes('Also check the weather') && el.querySelector('[data-message-delivery]'));
    const first = rows.find((el) => el.innerText.includes('LINGER 25'));
    return { followMarker: follow?.querySelector('[data-message-delivery]')?.getAttribute('data-message-delivery'), followText: follow?.querySelector('[data-message-delivery]')?.innerText.trim(),
      inUpNext: Boolean(follow?.closest('[data-up-next]')), firstMarker: first?.querySelector('[data-message-delivery]')?.getAttribute('data-message-delivery') ?? undefined,
      sentTo: [...document.querySelectorAll('[data-message-delivery]')].filter((el) => /^Sent to/.test(el.innerText.trim())).length };
  })()`);
  results.followUp = follow;
  if (AFTER) check("followUpKeepsItsMarker", Boolean(follow.followMarker) && !follow.firstMarker && follow.sentTo === 0, follow);
  await photograph("6-follow-up");
  await call("dashboard:stopChat", { key: KEY, id: followChat });
  await until(() => idle(followChat), "the follow-up chat settling", 120);

  // 5. Held for a usage reset: the reply ran a step, then Grok's plan ran out until a reset 25 s away.
  const token = String(app.rows("runners").find((row) => !row.revoked)?.token);
  const usage = (usedPercent: number, resetsAt: number) => call("usage:report", { token, engine: "grok", limits: { windows: [{ id: "five_hour", label: "5-hour", usedPercent, resetsAt, minutes: 300 }], at: Date.now() }, hit: null });
  await usage(20, Date.now() + 7_200_000);
  const heldChat = await newChat("Usage reset");
  await openChat(heldChat);
  await send("RESET-CHECK finish after the subscription reset");
  await until(() => app.fakeLog(acp).some((entry) => entry.awaitingResetSeed), "the step before the reset", 60);
  const resetAt = Date.now() + 25_000;
  await usage(100, resetAt);
  await until(async () => Boolean((await app.getChat(heldChat) as { waiting?: unknown }).waiting), "the chat to wait for its reset", 30);
  await sleep(1500);
  const heldSeen = await js<{ markers: string[]; texts: string[]; row?: string; note?: string }>(`({
    markers: [...document.querySelectorAll('[data-message-delivery]')].map((el) => el.getAttribute('data-message-delivery')),
    texts: [...document.querySelectorAll('[data-message-delivery]')].map((el) => el.innerText.trim()),
    row: document.querySelector('[data-reply-stage]')?.innerText.trim(), note: document.querySelector('[data-reset-wait]')?.innerText.trim(),
  })`);
  results.held = heldSeen;
  const heldHeader = await js<string | undefined>(`document.querySelector('[data-live-reply] [data-work] > p')?.innerText.trim()`);
  results.held = { ...heldSeen, header: heldHeader };
  if (AFTER) check("heldInTheRow", Boolean(heldSeen.note) && heldSeen.row === "Waiting for Grok Build's usage to reset" && /^Waiting for \d+s$/.test(heldHeader ?? "") && heldSeen.markers.length === 0, results.held);
  await photograph("7-held");
  await until(() => Date.now() >= resetAt, "the reset", 40);
  await until(() => idle(heldChat), "the reply after the reset", 120);

  // 6. A message that could not be sent: it stays, with Retry and Edit, and no reply is said to be on its way.
  await openChat(sendingChat);
  await browser.send("Network.enable");
  try {
    await browser.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await until(() => js<boolean>(`Boolean(document.querySelector('[data-offline]'))`), "the offline note", 30);
    await send("Sent while offline");
    await until(() => js<boolean>(`Boolean(document.querySelector('[data-pending="failed"] [data-unsent]'))`), "the unsent message", 30);
    await sleep(800);
    const unsent = await js<{ text: string; buttons: string[]; row: boolean; header: boolean }>(`(() => { const box = document.querySelector('[data-pending="failed"] [data-unsent]'); return {
      text: box.innerText.trim(), buttons: [...box.querySelectorAll('button')].map((b) => b.innerText.trim()),
      row: Boolean(document.querySelector('[data-reply-stage]')), header: Boolean(document.querySelector('[data-live-reply], [data-role="assistant"][data-thinking]')) }; })()`);
    results.failedSend = unsent;
    if (AFTER) check("failedSendKeepsRetryAndEdit", unsent.buttons.includes("Retry") && unsent.buttons.includes("Edit") && !unsent.row && !unsent.header, unsent);
    await photograph("8-failed-send");
  } finally {
    await browser.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  }
  await until(async () => (await app.messagesOf(sendingChat)).some((m) => m.text.trim() === "Sent while offline") && await idle(sendingChat), "the unsent message sent after reconnecting", 90);

  // 7. Stopped and failed replies keep their own rows, and say nothing under the bubble.
  await openChat(busyChat);
  await sleep(800);
  const stopped = await js<{ row: boolean; markers: string[] }>(`({ row: Boolean(document.querySelector('[data-run-interrupted]')), markers: [...document.querySelectorAll('[data-message-delivery]')].map((el) => el.getAttribute('data-message-delivery')) })`);
  await photograph("9-stopped", ONE);
  const failedChat = await newChat("Failed reply");
  await call("dashboard:sendChat", { key: KEY, id: failedChat, text: "REJECT this one" });
  await until(() => idle(failedChat), "the refused reply", 60);
  await openChat(failedChat);
  await sleep(800);
  const failed = await js<{ row: boolean; markers: string[] }>(`({ row: Boolean(document.querySelector('[data-turn-error-code]')), markers: [...document.querySelectorAll('[data-message-delivery]')].map((el) => el.getAttribute('data-message-delivery')) })`);
  await photograph("10-failed-reply", ONE);
  results.endings = { stopped, failed };
  if (AFTER) check("endingsKeepTheirRows", stopped.row && failed.row && !stopped.markers.length && !failed.markers.length, results.endings);

  results.overflow = overflow;
  if (AFTER) check("nothingScrollsSidewaysAt390", Object.values(overflow).every((value) => value <= 0), overflow);
  check("noPageErrors", browser.errors.length === 0, browser.errors.slice(0, 5));
} catch (error) {
  check("completed", false, String(error instanceof Error ? error.stack : error).slice(0, 1500));
  try { const image = await browser!.send("Page.captureScreenshot", { format: "png" }) as { data: string }; writeFileSync(join(OUT, "FAILED.png"), Buffer.from(image.data, "base64")); } catch { /* the browser may be what failed */ }
} finally {
  const passed = await app.finish(results);
  if (existsSync(world)) rmSync(world, { recursive: true, force: true });
  process.exitCode = passed ? 0 : 1;
}
