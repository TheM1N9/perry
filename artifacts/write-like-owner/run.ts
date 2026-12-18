/**
 * Issue #673, end to end: Settings › How you write shows style notes and vocabulary, each with a switch that stops
 * Perry using them without deleting them; an owner's scheduled job (say, drafting replies) is written with the
 * style notes; speech gets the vocabulary. A fresh production Perry on a spare port with a temporary PERRY_HOME,
 * the real runner and Grok Build played by ../engine-acp/fake-agent.ts. Headless Chrome only; nothing touches the
 * owner's Perry, mail or pointer. The temporary home is deleted at the end.
 *
 *   pnpm build && PERRY_E2E_BROWSER="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
 *     bun artifacts/write-like-owner/run.ts artifacts/write-like-owner
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { FAKE_AGENT, perry, sleep } from "../engine-acp/harness";

const outDir = resolve(process.argv[2] ?? "artifacts/write-like-owner");
const NOTE = "Open with Hey and sign off with Cheers.";
const WORD = "OrbitOps";
for (const name of ["OPENAI_API_KEY", "CODEX_API_KEY", "ANTHROPIC_API_KEY", "XAI_API_KEY"]) delete process.env[name];

let grokHome = "";
const p = await perry({
  name: "write-like-owner", outDir, engine: "grok",
  runnerEnv: (home) => {
    grokHome = join(home, "fake-grok");
    for (const dir of [grokHome, join(home, "codex-empty"), join(home, "claude-config")]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(grokHome, "grok-signed-in"), "yes");
    return {
      PERRY_GROK_COMMAND: `"${process.execPath}" "${FAKE_AGENT}" --profile grok`, FAKE_ACP_HOME: grokHome,
      CODEX_HOME: join(home, "codex-empty"), CLAUDE_CONFIG_DIR: join(home, "claude-config"),
      PERRY_CLAUDE_COMMAND: join(home, "missing-claude"), PERRY_OPENCODE_COMMAND: JSON.stringify(join(home, "missing-opencode")),
    };
  },
});
const { BASE, KEY, call, check, notes, until, rows, logs, computers } = p;
const prompts = () => existsSync(join(grokHome, "log.jsonl"))
  ? readFileSync(join(grokHome, "log.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => typeof entry.prompt === "string")
  : [];
const job = (id: string) => rows("jobs").find((row) => row._id === id)!;
async function runJob(id: string) {
  const before = prompts().length;
  const since = Date.now();
  await call("jobs:runNow", { key: KEY, id });
  await until(() => prompts().length > before && rows("codexTurns").some((turn) => turn.conversationId === job(id).conversationId && turn.createdAt >= since - 1000 && ["done", "error"].includes(turn.status)), "the job's run", 150);
  return prompts().at(-1)!;
}

let passed = false;
try {
  p.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server to start", 120);
  p.start("runner");
  await until(async () => (await computers()).some((item) => item.online && item.engines.some((engine) => engine.kind === "grok" && engine.signedIn)), "the runner with Grok signed in", 150);

  // The owner adds a style note and a product name on the page (below, through the browser) — first through the API,
  // so the job run is not waiting on the browser.
  await call("writing:change", { key: KEY, kind: "style", text: NOTE });
  await call("writing:change", { key: KEY, kind: "words", text: WORD });

  const id = await call<string>("jobs:saveFromDashboard", { key: KEY, name: "Draft inbox replies", prompt: "Draft short replies to today's unread mail. Do not send anything.", schedule: "0 9 * * *" });
  const on = await runJob(id);
  check("ownerJob_getsStyleNotes", String(on.context ?? "").includes(NOTE), (on.context ?? "").slice(0, 600));

  const speechOn = await call<{ vocabulary: string }>("writing:speech", { key: KEY });
  check("speech_getsVocabulary", speechOn.vocabulary.split(", ").includes(WORD), speechOn.vocabulary);

  // The page: both sections on, then switched off with synthetic clicks, then reloaded.
  const browser = await p.openBrowser();
  const evaluate = browser.evaluate as (expression: string) => Promise<any>;
  const send = browser.send as (method: string, params?: object) => Promise<any>;
  const open = async () => {
    await send("Page.navigate", { url: `${BASE}/settings/writing` });
    await until(() => evaluate(`Boolean(document.querySelector('section[aria-label="Vocabulary"] [role=switch]'))`), "How you write", 30);
    await sleep(500);
  };
  const shot = async (name: string) => {
    const image = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }) as { data: string };
    writeFileSync(join(outDir, name), Buffer.from(image.data, "base64"));
  };
  const state = () => evaluate(`(() => {
    const sw = (label) => document.querySelector('[role=switch][aria-label="' + label + '"]')?.getAttribute('aria-checked');
    const text = (s) => document.querySelector('section[aria-label="' + s + '"]')?.innerText ?? '';
    return { style: sw("Write drafts in my style"), words: sw("Use my vocabulary in speech"), styleText: text("Writing style"), wordsText: text("Vocabulary") };
  })()`) as Promise<{ style: string; words: string; styleText: string; wordsText: string }>;
  await open();
  const before = await state();
  check("page_showsNoteAndWord_on", before.style === "true" && before.words === "true" && before.styleText.includes(NOTE) && before.wordsText.includes(WORD), before);
  await shot("on-desktop.png");

  for (const label of ["Write drafts in my style", "Use my vocabulary in speech"]) {
    await evaluate(`document.querySelector('[role=switch][aria-label=' + JSON.stringify(${JSON.stringify(label)}) + ']').click(); true`);
  }
  await until(async () => { const s = await state(); return s.style === "false" && s.words === "false"; }, "both switches off", 15);
  await open();
  const after = await state();
  check("page_offPersistsAndKeepsLists", after.style === "false" && after.words === "false" && after.styleText.includes(NOTE) && after.wordsText.includes(WORD)
    && after.styleText.includes("Off.") && !after.styleText.includes("Learn from sent mail") && !after.wordsText.includes("Learn names and terms"), after);
  await shot("off-desktop.png");
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await open();
  check("page_noSidewaysScroll_390", await evaluate(`document.documentElement.scrollWidth <= window.innerWidth`));
  await shot("off-phone.png");

  const off = await runJob(id);
  check("ownerJob_noStyleWhenOff", !String(off.context ?? "").includes(NOTE));
  const speechOff = await call<{ vocabulary: string }>("writing:speech", { key: KEY });
  check("speech_noVocabularyWhenOff", speechOff.vocabulary === "", speechOff.vocabulary);
  const row = rows("writing")[0];
  check("listsKept", row.style?.includes(NOTE) && row.words?.includes(WORD), { style: row.style, words: row.words });
} catch (error) {
  check("ran", false, String(error));
  notes.serverLog = logs.server.split("\n").slice(-30);
} finally {
  passed = await p.finish();
}
process.exit(passed ? 0 : 1);
