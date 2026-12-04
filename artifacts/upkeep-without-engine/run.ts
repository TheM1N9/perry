/**
 * Perry's own upkeep (the built-in jobs: heartbeat, daily summary, memory
 * consolidation, Brain review) on a new install with no engine ready, end to
 * end: a fresh Perry from the production build and the real runner
 * (../engine-acp/harness.ts), the minute cron running the jobs as it would at
 * their times. Before an engine is chosen, installed and signed in, they make
 * no turn and no chat, fail nothing, and the Board says what they wait for.
 * Once Grok Build (the fake ACP agent) is the default and signed in, they run
 * on it as usual, except the heartbeat, which reads accounts without native
 * tools and so waits for Codex or Claude Code. See README.md.
 *
 *   pnpm build && bun artifacts/upkeep-without-engine/run.ts /tmp/perry-upkeep
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FAKE_AGENT, perry, sleep } from "../engine-acp/harness";

const outDir = process.argv[2] ?? join(process.env.TMPDIR ?? "/tmp", "perry-upkeep-without-engine");
const BUILTINS = ["heartbeat", "daily-summary", "consolidate", "brain-review"];
/** What the server logs when a turn fails before it starts ("turn failed: Perry has no default engine yet…"). */
const NOT_A_FAILURE = /turn failed/i;
// A real engine on this computer must not be used: Codex and Claude Code get empty homes and no keys.
for (const name of ["OPENAI_API_KEY", "CODEX_API_KEY", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "XAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"]) delete process.env[name];

let fakeHome = "";
const p = await perry({
  name: "upkeep",
  outDir,
  engine: null,
  runnerEnv: (home) => {
    fakeHome = join(home, "fake-acp");
    for (const dir of [fakeHome, join(home, "codex-empty"), join(home, "claude-empty")]) mkdirSync(dir, { recursive: true });
    return {
      PERRY_GROK_COMMAND: `"${process.execPath}" "${FAKE_AGENT}" --profile grok`,
      FAKE_ACP_HOME: fakeHome,
      CODEX_HOME: join(home, "codex-empty"),
      CLAUDE_CONFIG_DIR: join(home, "claude-empty"),
      PERRY_OPENCODE_COMMAND: JSON.stringify(join(home, "missing-opencode")),
      PERRY_ANTIGRAVITY_RELEASE: join(home, "no-antigravity.json"),
    };
  },
});
const { BASE, KEY, call, check, notes, until, rows, computers, logs } = p;

type Job = { id: string; name: string; builtin?: string; chatId?: string; lastRunAt?: number; lastResult?: string; lastError?: string; noEngine?: string; waiting?: unknown };
type Thread = { id: string; status: string; label: string; now?: string };
const jobs = async () => (await call<Job[]>("jobs:list")).filter((job) => job.builtin && BUILTINS.includes(job.builtin));
const named = async (kind: string) => (await jobs()).find((job) => job.builtin === kind)!;
const jobChats = () => rows("conversations").filter((chat) => chat.jobId);
const jobTurns = () => { const chats = new Set(jobChats().map((chat) => chat._id)); return rows("codexTurns").filter((turn) => chats.has(turn.conversationId)); };
const failedRuns = () => { const chats = new Set(jobChats().map((chat) => chat._id)); return rows("runs").filter((run) => chats.has(run.conversationId) && run.status === "error"); };
const board = async () => (await call<{ threads: Thread[] }>("board:get", { key: KEY })).threads;
/** The Board's line for a job, as the Work page shows it. */
const onBoard = async (job: Job) => (await board()).find((thread) => thread.id === `job:${job.id}`);
/** Each built-in job due every minute, so the minute cron (jobs.tick) runs them as it would at their times. */
const everyMinute = async () => { for (const job of await jobs()) await call("jobs:update", { id: job.id, schedule: "* * * * *", enabled: true }); };

let runner = null as ReturnType<typeof p.start> | null;
try {
  p.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server to start", 90);
  await call("jobs:tick");
  await until(async () => BUILTINS.every((kind) => rows("jobs").some((job) => job.builtin === kind)), "the built-in jobs", 60);
  runner = p.start("runner");
  await until(async () => (await computers()).some((item) => item.online && item.engines.some((engine) => engine.kind === "grok" && engine.installed)), "the runner to report Grok Build installed", 120);
  const real = (await computers()).flatMap((item) => item.engines).filter((engine) => engine.kind !== "grok" && engine.signedIn);
  notes.engines = (await computers()).flatMap((item) => item.engines).map((engine) => `${engine.kind}: ${engine.installed ? "installed" : "not installed"}, ${engine.signedIn ? "signed in" : "not signed in"}`);
  if (real.length) throw new Error(`a real engine is signed in (${real.map((engine) => engine.kind).join(", ")}): stopped before anything ran`);

  // 1. A new install: no engine chosen. The cron's runs make nothing and fail nothing; the Board says why.
  const firstAt = Date.now();
  await everyMinute();
  // Come due: each has waited for an engine, or (before this change) gone on to a turn.
  await until(async () => (await jobs()).every((job) => Boolean(job.noEngine) || (job.lastRunAt ?? 0) >= firstAt), "every built-in job to come due", 150);
  await sleep(10_000);
  const fresh = await jobs();
  check("noEngineChosen_noTurnOrChat", jobTurns().length === 0 && jobChats().length === 0, { turns: jobTurns().length, chats: jobChats().length });
  check("noEngineChosen_nothingFailed", failedRuns().length === 0 && fresh.every((job) => !job.lastError) && !NOT_A_FAILURE.test(logs.server),
    { failedRuns: failedRuns().map((run) => run.error), lastErrors: fresh.map((job) => job.lastError).filter(Boolean), serverSaid: logs.server.split("\n").filter((line) => NOT_A_FAILURE.test(line)).slice(0, 5) });
  check("noEngineChosen_saysWhy", fresh.every((job) => /Settings → Engines/.test(job.noEngine ?? "") || /Codex or Claude Code/.test(job.noEngine ?? "")), fresh.map((job) => `${job.builtin}: ${job.noEngine}`));
  const shown = await onBoard(await named("daily-summary"));
  check("noEngineChosen_boardWaits", shown?.label === "Waiting for an engine" && shown.status === "queued" && /Settings → Engines/.test(shown.now ?? ""), shown);
  notes.firstPass = { seconds: Math.round((Date.now() - firstAt) / 1000), jobs: fresh.map((job) => ({ builtin: job.builtin, noEngine: job.noEngine, lastRunAt: job.lastRunAt ?? null })) };

  // Paused, a job no longer says it waits for an engine: the Board says it is paused.
  const heartbeatId = (await named("heartbeat")).id;
  await call("jobs:setEnabled", { key: KEY, id: heartbeatId, enabled: false });
  const paused = await named("heartbeat");
  const pausedThread = await onBoard(paused);
  check("pausedForgetsTheWait", !paused.noEngine && pausedThread?.label === "Paused", { noEngine: paused.noEngine ?? null, board: pausedThread });

  // 1b. Still no engine chosen, while another computer reports Codex signed in and able to work without native
  //     tools (what the heartbeat needs). With no engine chosen, routing has nowhere to send it: it still opens
  //     no chat. The computer is only reported, so nothing could reach a real Codex.
  const LAPTOP = `laptop-${Date.now()}`;
  const laptop = await call<string>("runner:createToken", { name: "laptop", token: LAPTOP });
  let seen = 0;
  const present = async () => {
    if (Date.now() - seen < 20_000) return;
    seen = Date.now();
    await call("runner:checkIn", { token: LAPTOP, platform: "linux", hostname: "laptop" });
    await call("engines:report", { token: LAPTOP, engines: [{ kind: "codex", installed: true, signedIn: true, auth: { type: "chatgpt", label: "ChatGPT" }, models: [], guestLockdown: true }] });
  };
  await present();
  await call("jobs:update", { id: heartbeatId, schedule: "* * * * *", enabled: true });
  await until(async () => { await present(); return Boolean((await named("heartbeat")).noEngine) || jobChats().length > 0; }, "the heartbeat to come due beside a signed-in Codex", 150);
  await sleep(5_000);
  const beside = await named("heartbeat");
  check("noEngineChosen_lockableCodexElsewhere_noChat", jobChats().length === 0 && jobTurns().length === 0 && /Settings → Engines/.test(beside.noEngine ?? ""),
    { chats: jobChats().length, turns: jobTurns().length, noEngine: beside.noEngine ?? null });
  await call("runner:revokeRunner", { runnerId: laptop });

  // 2. Grok Build chosen as the default, but not signed in yet: still nothing, and the words name it.
  await call("dashboard:setDefaultEngine", { key: KEY, engine: "grok" });
  const chosenAt = Date.now();
  await until(async () => /Grok Build is installed and signed in/.test((await named("daily-summary")).noEngine ?? ""), "the daily summary to wait for Grok Build", 150);
  check("signedOut_noTurnOrFailure", jobTurns().length === 0 && jobChats().length === 0 && failedRuns().length === 0 && !NOT_A_FAILURE.test(logs.server),
    { daily: (await named("daily-summary")).noEngine, seconds: Math.round((Date.now() - chosenAt) / 1000) });

  // 3. Signed in (the runner, started again, reports it): the jobs run on Grok Build as usual. The heartbeat
  //    reads accounts without native tools, which only Codex and Claude Code can do, so it goes on waiting.
  writeFileSync(join(fakeHome, "grok-signed-in"), "yes");
  p.stop(runner);
  await sleep(2_000);
  runner = p.start("runner");
  await until(async () => (await computers()).some((item) => item.online && item.engines.some((engine) => engine.kind === "grok" && engine.signedIn)), "Grok Build signed in", 120);
  const readyAt = Date.now();
  const ran = ["daily-summary", "consolidate", "brain-review"];
  await until(async () => {
    const now = await jobs();
    return ran.every((kind) => { const job = now.find((item) => item.builtin === kind); return Boolean(job && !job.noEngine && job.lastResult && job.chatId); });
  }, "the daily summary, consolidation and Brain review to run on Grok Build", 240);
  const after = await jobs();
  const runsOk = ran.map((kind) => {
    const job = after.find((item) => item.builtin === kind)!;
    const turns = rows("codexTurns").filter((turn) => turn.conversationId === job.chatId);
    return { kind, turns: turns.length, engine: turns.at(-1)?.engine, status: turns.at(-1)?.status, lastError: job.lastError ?? null, result: job.lastResult?.slice(0, 80) };
  });
  check("engineReady_upkeepRuns", runsOk.every((job) => job.turns > 0 && job.engine === "grok" && !job.lastError), runsOk);
  const heartbeat = after.find((job) => job.builtin === "heartbeat")!;
  check("engineReady_heartbeatWaitsForCodexOrClaude", /Sign in to Codex or Claude Code/.test(heartbeat.noEngine ?? "") && !heartbeat.lastError && !heartbeat.chatId, { noEngine: heartbeat.noEngine, lastError: heartbeat.lastError });
  const daily = await onBoard(after.find((job) => job.builtin === "daily-summary")!);
  check("engineReady_boardNoLongerWaits", daily?.label !== "Waiting for an engine", daily);
  notes.secondPass = { seconds: Math.round((Date.now() - readyAt) / 1000), runs: runsOk };
  check("noFailedRunAnywhere", failedRuns().length === 0, failedRuns().map((run) => run.error));
} catch (error) {
  check("completed", false, String((error as Error)?.stack ?? error));
} finally {
  // Nothing more runs by the clock while it stops.
  for (const job of await jobs().catch(() => [] as Job[])) await call("jobs:update", { id: job.id, enabled: false }).catch(() => undefined);
}
process.exit(await p.finish() ? 0 : 1);
