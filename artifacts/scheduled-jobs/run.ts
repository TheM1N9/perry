/**
 * Why Perry's built-in scheduled jobs kept failing, end to end, each reproduced and shown fixed: a fresh Perry from
 * the production build and the real runner (../engine-acp/harness.ts), Claude Code played by ./fake-claude.mjs and
 * Grok Build by ../engine-acp/fake-agent.ts. Codex gets an empty home. Nothing touches the owner's Perry.
 *
 *   1. deadSession_*        a Claude job chat whose session is gone ("No conversation found with session ID")
 *   2. offlineComputer_*    a built-in job's chat pinned to a computer that is offline moves; a job the owner made
 *                           and an owner's chat stay pinned
 *      removedComputer_*    that computer removed from Perry: the owner's job moves, one that watches a folder never does
 *   3. heartbeatPastCap_*   Claude past the 90% background cap and nothing else able to run the heartbeat,
 *                           and a heartbeat already waiting days for the reset
 *   4. retiredModel_*       a job routed to Grok Build with a model its model list still names but its agent dropped
 *   5. duplicates_*         two copies of each built-in job, the way a computer joining sync left them
 *
 * The cause of 5 (a computer that joins sync ran the minute cron before the group's jobs reached it) is replayed
 * with two Perrys in ./join.ts. See README.md.
 *
 *   pnpm build && bun artifacts/scheduled-jobs/run.ts /tmp/perry-scheduled-jobs
 */
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";

const outDir = process.argv[2] ?? join(process.env.TMPDIR ?? "/tmp", "perry-scheduled-jobs");
const FAKE_CLAUDE = join(REPO, "artifacts", "scheduled-jobs", "fake-claude.mjs");
const RETIRED = "grok-fake-4.7";
for (const name of ["OPENAI_API_KEY", "CODEX_API_KEY", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "XAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"]) delete process.env[name];

let claudeHome = "";
let grokHome = "";
const p = await perry({
  name: "scheduled-jobs",
  outDir,
  // The owner's default is Claude Code, as on the install these failures came from.
  engine: "claude",
  runnerEnv: (home) => {
    claudeHome = join(home, "fake-claude");
    grokHome = join(home, "fake-grok");
    const bin = join(home, "bin");
    for (const dir of [claudeHome, grokHome, bin, join(home, "codex-empty"), join(home, "claude-config")]) mkdirSync(dir, { recursive: true });
    // Found first on PATH, ahead of any real `claude`; its real path ends in .mjs, so it runs with this runtime.
    if (!existsSync(join(bin, "claude"))) symlinkSync(FAKE_CLAUDE, join(bin, "claude"));
    writeFileSync(join(grokHome, "grok-signed-in"), "yes");
    writeFileSync(join(grokHome, "grok-retired-model"), RETIRED);
    return {
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
      FAKE_CLAUDE_HOME: claudeHome,
      CLAUDE_CONFIG_DIR: join(home, "claude-config"),
      PERRY_GROK_COMMAND: `"${process.execPath}" "${FAKE_AGENT}" --profile grok`,
      FAKE_ACP_HOME: grokHome,
      CODEX_HOME: join(home, "codex-empty"),
      PERRY_OPENCODE_COMMAND: JSON.stringify(join(home, "missing-opencode")),
      PERRY_ANTIGRAVITY_RELEASE: join(home, "no-antigravity.json"),
    };
  },
});
const { BASE, KEY, call, check, notes, until, rows, sql, computers, logs } = p;

type Row = Record<string, any> & { _id: string };
const jobs = () => rows("jobs");
const job = (id: string) => jobs().find((row) => row._id === id)!;
const builtin = (kind: string) => jobs().find((row) => row.builtin === kind)!;
const chat = (id: string) => rows("conversations").find((row) => row._id === id);
const claudeLog = () => existsSync(join(claudeHome, "log.jsonl")) ? readFileSync(join(claudeHome, "log.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
const realRunner = () => rows("runners").find((row) => !row.revoked && row.name !== "Old PC")!;
/** Its chats' messages and runs, as the dashboard lists them; none for a job that never ran. */
const history = async (id?: string) => id ? { messages: (await p.messagesOf(id)).length, runs: (await p.runsOf(id)).length } : { messages: 0, runs: 0 };

/** Run a job now, as the Work page's Run now does, and wait until its run is over: a turn finished, or it waited, or it failed to start. */
async function runJob(id: string, seconds = 150): Promise<{ job: Row; turn?: Row }> {
  const since = Date.now();
  await call("jobs:runNow", { key: KEY, id });
  let turn: Row | undefined;
  await until(() => {
    const now = job(id);
    if (now.waiting || now.noEngine) return true;
    turn = now.conversationId ? p.turnsOf(now.conversationId).filter((row) => row.createdAt >= since - 1000).at(-1) : undefined;
    const settled = now.lastResult !== undefined || now.lastError !== undefined;
    return settled && (!turn || ["done", "error"].includes(turn.status));
  }, `the run of ${job(id).name}`, seconds);
  await sleep(1500);
  return { job: job(id), turn: turn && rows("codexTurns").find((row) => row._id === turn!._id) };
}

/** What a runner's report of an engine's limits says, once it has reached the server. */
const claudeWeekly = () => realRunner()?.usage?.claude?.limits?.windows?.find((window: Row) => window.id === "seven_day")?.usedPercent;
async function claudeUsage(weekly: number, fiveHour = 10) {
  writeFileSync(join(claudeHome, "usage.json"), JSON.stringify({ five_hour: fiveHour, seven_day: weekly, resetsInHours: 72 }));
  // A refresh asked within ten seconds of the last is that one (usage.requestRefresh): asked again until it reads.
  let asked = 0;
  await until(async () => {
    if (Date.now() - asked > 12_000) { asked = Date.now(); await call("usage:requestRefresh", { key: KEY }); }
    return claudeWeekly() === weekly;
  }, `Claude's weekly use to read ${weekly}%`, 120);
}

let runner: ReturnType<typeof p.start> | null = null;
/** Started, and done starting (it says "connected." once it has checked in and reported its engines). */
const startRunner = async () => {
  const connected = () => logs.runner.split("connected.").length - 1;
  const before = connected();
  runner = p.start("runner");
  await until(() => connected() > before, "the runner to connect", 150);
  await until(async () => (await computers()).some((item) => item.online && ["claude", "grok"].every((kind) => item.engines.some((engine) => engine.kind === kind && engine.signedIn))), "the runner with Claude and Grok signed in", 150);
};
try {
  p.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server to start", 120);
  await call("jobs:tick");
  // A made-up owner: what each new session is told about them, and an old one is not told again.
  await call("dashboard:saveUserMd", { key: KEY, text: "# About me\n\nI am a made-up person who designs lamps and likes short replies." });
  await startRunner();
  const real = (await computers()).flatMap((item) => item.engines).filter((engine) => !["claude", "grok"].includes(engine.kind) && engine.signedIn);
  if (real.length) throw new Error(`a real engine is signed in (${real.map((engine) => engine.kind).join(", ")}): stopped before anything ran`);
  const daily = builtin("daily-summary")._id;
  const heartbeat = builtin("heartbeat")._id;

  // 1. A Claude job chat whose session Claude Code no longer has. The first run makes the session; the session's
  //    file goes (a chat from another computer, a cleared config) and the runner starts again, so no warm process
  //    stands in for it; the next run resumes it and Claude Code says there is no such conversation.
  const first = await runJob(daily);
  const dailyChat = first.job.conversationId as string;
  const lost = chat(dailyChat)?.resume?.cursor as string | undefined;
  notes.deadSession_setup = { firstRun: first.turn?.status, engine: first.turn?.engine, cursor: lost ?? null };
  if (!lost || first.turn?.status !== "done") throw new Error("the daily summary's first run on Claude did not make a session");
  // An owner's chat in a project loses its session the same way: the new one needs the project's instructions again.
  const project = await call<string>("projects:create", { key: KEY, name: "Lamps", instructions: "Answer in one line." });
  const projectChat = await call<string>("dashboard:createChat", { key: KEY });
  await call("projects:moveChat", { key: KEY, id: projectChat, projectId: project });
  await p.exchange(projectChat, "Which lamp first?");
  const projectLost = chat(projectChat)?.resume?.cursor as string | undefined;
  for (const session of [lost, projectLost]) rmSync(join(claudeHome, "sessions", `${session}.json`));
  p.stop(runner);
  await until(() => runner!.exitCode !== null || runner!.signalCode !== null, "the runner to stop", 30);
  await startRunner();
  const resumed = await runJob(daily);
  const after = chat(dailyChat)?.resume?.cursor as string | undefined;
  const missed = claudeLog().filter((entry) => entry.missing === lost);
  const fresh = claudeLog().filter((entry) => entry.message?.session === after);
  check("deadSession_runSucceeds", resumed.turn?.status === "done" && !resumed.job.lastError, { status: resumed.turn?.status, error: resumed.turn?.error ?? resumed.job.lastError ?? null });
  check("deadSession_resumedTheMissingOneOnce", missed.length === 1, { askedForMissing: missed.length });
  check("deadSession_newSessionTakesOver", Boolean(after) && after !== lost && fresh.length > 0, { before: lost, after: after ?? null });
  check("deadSession_keepsTheChatSoFar", fresh.some((entry) => entry.message.history === true), fresh.map((entry) => entry.message));
  const again = await runJob(daily);
  check("deadSession_nextRunResumesTheNewOne", again.turn?.status === "done" && chat(dailyChat)?.resume?.cursor === after && claudeLog().filter((entry) => entry.missing === lost).length === 1,
    { status: again.turn?.status, cursor: chat(dailyChat)?.resume?.cursor ?? null });
  await p.exchange(projectChat, "And after that?").catch((error) => { notes.projectChat = String(error).slice(0, 300); });
  const projectNow = chat(projectChat)?.resume?.cursor as string | undefined;
  const projectTold = claudeLog().filter((entry) => entry.message?.session === projectNow).map((entry) => ({ project: entry.message.project, history: entry.message.history }));
  check("deadSession_projectChatIsToldItsProjectAgain", Boolean(projectLost) && projectNow !== projectLost && projectTold[0]?.project === true && projectTold[0]?.history === true, { newSession: projectNow !== projectLost, told: projectTold });

  // 2. The daily summary's chat pinned to a computer that is offline (last heard from ten minutes ago): it runs on the
  //    computer that is online, starting a session there. A job the owner made and an owner's own chat, pinned the same
  //    way, stay on their computer.
  const OLD = `old-pc-${Date.now()}`;
  const old = await call<string>("runner:createToken", { name: "Old PC", token: OLD });
  await call("runner:checkIn", { token: OLD, platform: "linux", hostname: "old-pc" });
  await call("engines:report", { token: OLD, engines: [{ kind: "claude", installed: true, signedIn: true, auth: { type: "claude.ai", label: "Claude" }, models: [], guestLockdown: true }] });
  sql(`UPDATE "doc_runners" SET doc = json_set(doc, '$.lastSeenAt', ?) WHERE _id = ?`, [Date.now() - 600_000, old]);
  sql(`UPDATE "doc_conversations" SET doc = json_set(doc, '$.codexRunnerId', ?) WHERE _id = ?`, [old, dailyChat]);
  const before = chat(dailyChat)?.resume?.cursor;
  const moved = await runJob(daily);
  check("offlineComputer_jobRunsOnAnOnlineOne", moved.turn?.status === "done" && !moved.job.lastError && moved.turn?.runnerId === realRunner()._id,
    { status: moved.turn?.status ?? null, error: moved.turn?.error ?? moved.job.lastError ?? null, ranOn: moved.turn?.runnerId === realRunner()._id ? "the online runner" : moved.turn?.runnerId ?? null });
  check("offlineComputer_chatMovesAndStartsASession", chat(dailyChat)?.codexRunnerId === realRunner()._id && chat(dailyChat)?.resume?.cursor !== before,
    { pinnedToOnline: chat(dailyChat)?.codexRunnerId === realRunner()._id, sessionBefore: before, sessionAfter: chat(dailyChat)?.resume?.cursor ?? null });
  const toldAbout = (session?: string) => claudeLog().filter((entry) => entry.message?.session === session).map((entry) => entry.message.about);
  // The old session had been told by its last turn, so a turn prepared for it would have left About me out.
  check("offlineComputer_newSessionIsToldAboutTheOwner", chat(dailyChat)?.resume?.cursor !== before && toldAbout(chat(dailyChat)?.resume?.cursor)[0] === true && toldAbout(before).at(-1) === true,
    { newSession: toldAbout(chat(dailyChat)?.resume?.cursor), oldSession: toldAbout(before) });
  // Two jobs the owner made, one on a schedule and one that watches a folder; each has run once, so has a session.
  const drop = join(p.home, "drop");
  mkdirSync(drop, { recursive: true });
  const ask = { key: KEY, prompt: "Look over the files in the reports folder and say what is new." };
  const made = {
    scheduled: await call<string>("jobs:saveFromDashboard", { ...ask, name: "Owner's report check", schedule: "0 9 * * *" }),
    folder: await call<string>("jobs:saveFromDashboard", { ...ask, name: "Owner's folder check", folder: drop }),
  };
  const madeChats: Record<string, string> = {};
  for (const [kind, id] of Object.entries(made)) {
    const ran = await runJob(id);
    if (ran.turn?.status !== "done") throw new Error(`the owner's ${kind} job did not run on its own computer: ${ran.job.lastError}`);
    madeChats[kind] = ran.job.conversationId;
    sql(`UPDATE "doc_conversations" SET doc = json_set(doc, '$.codexRunnerId', ?) WHERE _id = ?`, [old, ran.job.conversationId]);
  }
  /** Run an owner's job pinned to Old PC, and what became of it. */
  const runMade = async (kind: "scheduled" | "folder") => {
    const session = chat(madeChats[kind])?.resume?.cursor ?? null;
    const ran = await runJob(made[kind]);
    const now = chat(madeChats[kind]);
    return {
      status: ran.turn?.status ?? null, error: (ran.turn?.error ?? ran.job.lastError ?? null) as string | null,
      pinnedTo: now?.codexRunnerId === old ? "Old PC" : now?.codexRunnerId === realRunner()._id ? "the online runner" : null,
      sessionKept: Boolean(session) && now?.resume?.cursor === session,
    };
  };
  for (const kind of ["scheduled", "folder"] as const) {
    const stayed = await runMade(kind);
    check(`offlineComputer_owners${kind === "folder" ? "Folder" : ""}JobStaysPinned`, stayed.pinnedTo === "Old PC" && stayed.sessionKept && stayed.status !== "done" && /runner for this chat is offline/.test(stayed.error ?? ""), stayed);
  }
  const own = await call<string>("dashboard:createChat", { key: KEY });
  sql(`UPDATE "doc_conversations" SET doc = json_set(doc, '$.codexRunnerId', ?, '$.engine', 'claude') WHERE _id = ?`, [old, own]);
  await call("dashboard:sendChat", { key: KEY, id: own, text: "SAY hello" }).catch((error) => { notes.ownerChatSend = String(error); });
  await until(async () => { const runs = await p.runsOf(own); return runs.length > 0 && runs.every((run) => run.status !== "running"); }, "the owner's chat to settle", 60).catch(() => {});
  const ownRuns = await p.runsOf(own);
  const ownChat = await p.getChat(own);
  check("offlineComputer_ownersChatStaysPinned", chat(own)?.codexRunnerId === old && /offline/i.test(`${ownChat.lastError ?? ""} ${notes.ownerChatSend ?? ""}`),
    { runs: ownRuns.map((run) => run.status), lastError: ownChat.lastError ?? notes.ownerChatSend ?? null });
  // 2b. Old PC removed for good (Settings → Computers): the scheduled job goes on elsewhere, as before these fixes; the
  //     one that watches a folder there does not, and says why.
  await call("dashboard:revokeRunner", { key: KEY, runnerId: old });
  const released = await runMade("scheduled");
  check("removedComputer_ownersJobMoves", released.status === "done" && !released.error && released.pinnedTo === "the online runner", released);
  const folderJob = await runMade("folder");
  check("removedComputer_folderJobNeverMoves", folderJob.pinnedTo === "Old PC" && folderJob.status !== "done" && /watches a folder on Old PC, which was removed/.test(folderJob.error ?? ""), folderJob);

  // 3. Claude Code at 95% of its week, Codex not signed in, Grok Build unable to work without native tools: before,
  //    the heartbeat waited three days for Claude's reset. It is essential and cheap, so it runs within 97%.
  await claudeUsage(95);
  const beat = await runJob(heartbeat);
  check("heartbeatPastCap_runs", beat.turn?.status === "done" && !beat.job.waiting && beat.turn?.engine === "claude",
    { status: beat.turn?.status ?? null, waiting: beat.job.waiting ?? null, engine: beat.turn?.engine ?? null });
  check("heartbeatPastCap_saysWhy", /essential and cheap/.test(beat.job.route?.why ?? ""), beat.job.route?.why ?? null);

  // 4. The daily summary, past Claude's cap, moves to Grok Build, whose model list (from `grok models`) still names a
  //    model its agent no longer offers, as its default. Before, the run failed: "Grok Build no longer offers the model".
  const listedBefore = (await call<Array<{ id: string; engine: string }>>("models:list", {})).filter((model) => model.engine === "grok").map((model) => model.id);
  const grok = await runJob(daily);
  check("retiredModel_runSucceeds", grok.turn?.status === "done" && !grok.job.lastError && grok.turn?.engine === "grok",
    { status: grok.turn?.status ?? null, engine: grok.turn?.engine ?? null, error: grok.turn?.error ?? grok.job.lastError ?? null, routedModel: grok.job.route?.model ?? null, listedBefore });
  await until(async () => !(await call<Array<{ id: string; engine: string }>>("models:list", {})).some((model) => model.engine === "grok" && model.id === RETIRED), "Grok Build's list to drop the retired model", 90)
    .then(() => check("retiredModel_listRefreshed", true, { listedBefore }), () => check("retiredModel_listRefreshed", false, { listedBefore }));
  const next = await runJob(daily);
  check("retiredModel_nextRunPicksAnOfferedModel", next.turn?.status === "done" && Boolean(next.job.route?.model) && next.job.route?.model !== RETIRED,
    { status: next.turn?.status ?? null, routedModel: next.job.route?.model ?? null });

  // 3b. The heartbeat's room past the cap is bounded: at 98% it waits for the reset like other background work.
  await claudeUsage(98);
  const full = await runJob(heartbeat);
  check("heartbeatPastCap_boundedAt97", Boolean(full.job.waiting) && /No engine has room/.test(full.job.waiting?.why ?? ""), { waiting: full.job.waiting ?? null });
  // 3c. Back at 95%, the heartbeat still holds the three-day wait it was given, as on an install from before this
  //     change. At its next time (every minute here, by the minute cron) it runs, and the wait is let go.
  await claudeUsage(95);
  const waitedSince = Date.now();
  const heldChat = job(heartbeat).conversationId as string;
  await call("jobs:update", { id: heartbeat, schedule: "* * * * *" });
  await until(() => p.turnsOf(heldChat).some((row) => row.createdAt >= waitedSince && row.status === "done") && !job(heartbeat).waiting, "the waiting heartbeat to run at its next time", 150)
    .then(() => check("heartbeatPastCap_earlierWaitLetGo", true, { waiting: job(heartbeat).waiting ?? null }),
      () => check("heartbeatPastCap_earlierWaitLetGo", false, { waiting: job(heartbeat).waiting ?? null, turns: p.turnsOf(heldChat).filter((row) => row.createdAt >= waitedSince).map((row) => row.status) }));
  await call("jobs:update", { id: heartbeat, schedule: "*/30 8-22 * * *" });
  // 3d. The five-hour window full and the week at 92%, within its 97%: it waits the hour, not for the week's reset.
  await claudeUsage(92, 98);
  const hour = await runJob(heartbeat);
  const waitsMinutes = hour.job.waiting ? Math.round((hour.job.waiting.until - Date.now()) / 60_000) : null;
  check("heartbeatPastCap_waitsOnlyForTheFullWindow", waitsMinutes !== null && waitsMinutes < 120, { waitsMinutes });
  // 3e. That waiting heartbeat comes due while no engine that can run it is signed in: the tick still starts the rest.
  const engines = realRunner().engines as Row[];
  const setEngines = (list: Row[]) => sql(`UPDATE "doc_runners" SET doc = json_set(doc, '$.engines', json(?)) WHERE _id = ?`, [JSON.stringify(list), realRunner()._id]);
  setEngines(engines.filter((engine) => engine.kind === "grok"));
  const due = Date.now();
  for (const id of [heartbeat, made.scheduled]) sql(`UPDATE "doc_jobs" SET doc = json_set(doc, '$.nextRunAt', ?) WHERE _id = ?`, [due - 1000, id]);
  const ticked = await call("jobs:tick").then(() => null, (error) => String(error).slice(0, 300));
  setEngines(engines);
  check("heartbeatNoEngine_otherJobsStillStart", ticked === null && job(made.scheduled).lastRunAt >= due && job(heartbeat).nextRunAt > due && Boolean(job(heartbeat).waiting),
    { tickError: ticked, otherJobStarted: job(made.scheduled).lastRunAt >= due, heartbeatWaits: Boolean(job(heartbeat).waiting) });
  await until(() => job(made.scheduled).lastResult !== undefined || job(made.scheduled).lastError !== undefined || Boolean(job(made.scheduled).waiting), "the owner's job to settle", 120);
  await claudeUsage(20);

  // 5. Two copies of each built-in job, each with its own chat where it has run, as a computer joining sync left them
  //    (./join.ts replays that). The heartbeat's original copy is the broken one ("The runner for this chat is offline").
  const originals = Object.fromEntries(["heartbeat", "daily-summary", "consolidate", "brain-review"].map((kind) => [kind, builtin(kind)]));
  const copies: Record<string, string> = {};
  for (const [kind, original] of Object.entries(originals)) {
    const made = await call<{ id: string }>("jobs:create", { name: original.name, schedule: original.schedule, prompt: original.prompt });
    sql(`UPDATE "doc_jobs" SET doc = json_set(doc, '$.builtin', ?) WHERE _id = ?`, [kind, made.id]);
    copies[kind] = made.id;
  }
  sql(`UPDATE "doc_jobs" SET doc = json_set(doc, '$.lastError', 'The runner for this chat is offline.') WHERE _id = ?`, [originals.heartbeat._id]);
  // The owner's own time for the heartbeat is on the copy that will be retired.
  const OWN_TIME = "15,45 9-20 * * *";
  await call("jobs:update", { id: originals.heartbeat._id, schedule: OWN_TIME });
  // A copy whose last run hit a plan's limit: retired, it must not be picked up as a run to make good.
  sql(`UPDATE "doc_jobs" SET doc = json_set(doc, '$.lastError', 'You have hit your usage limit.', '$.lastRunAt', ?) WHERE _id = ?`, [Date.now(), copies.consolidate]);
  const heartbeatChat = originals.heartbeat.conversationId as string | undefined;
  const kept = await history(heartbeatChat);
  notes.duplicates_before = jobs().filter((row) => row.builtin).map((row) => ({ builtin: row.builtin, id: row._id, chat: Boolean(row.conversationId), lastError: row.lastError ?? null }));
  await call("jobs:tick");
  const live = jobs().filter((row) => row.builtin);
  const retired = jobs().filter((row) => row.duplicateOf);
  check("duplicates_oneOfEach", ["heartbeat", "daily-summary", "consolidate", "brain-review"].every((kind) => live.filter((row) => row.builtin === kind).length === 1),
    live.map((row) => ({ builtin: row.builtin, id: row._id })));
  check("duplicates_keepsTheHealthyCopy", live.find((row) => row.builtin === "heartbeat")?._id === copies.heartbeat
    && ["daily-summary", "consolidate", "brain-review"].every((kind) => live.find((row) => row.builtin === kind)?._id === originals[kind]._id),
  { heartbeatKept: live.find((row) => row.builtin === "heartbeat")?._id === copies.heartbeat ? "the healthy copy" : "the broken original" });
  const retiredHeartbeat = job(originals.heartbeat._id);
  const historyAfter = await history(heartbeatChat);
  check("duplicates_retiredCopyKeepsItsHistory", retired.length === 4 && !retiredHeartbeat.enabled && retiredHeartbeat.duplicateOf === copies.heartbeat && retiredHeartbeat.name.endsWith("(duplicate)")
    && Boolean(heartbeatChat) && chat(heartbeatChat!)?.title === `⏰ ${retiredHeartbeat.name}` && historyAfter.messages === kept.messages && historyAfter.runs === kept.runs && kept.runs > 0,
  { retired: retired.length, name: retiredHeartbeat.name, enabled: retiredHeartbeat.enabled, chatTitle: heartbeatChat ? chat(heartbeatChat)?.title ?? null : null, before: kept, after: historyAfter });
  await call("jobs:tick");
  check("duplicates_stayDone", jobs().filter((row) => row.builtin).length === 4 && jobs().filter((row) => row.duplicateOf).length === 4, { builtins: jobs().filter((row) => row.builtin).length });

  check("duplicates_ownersScheduleCarriesOver", builtin("heartbeat").schedule === OWN_TIME && builtin("heartbeat").nextRunAt > Date.now(), { schedule: builtin("heartbeat").schedule });
  const spare = jobs().filter((row) => row.duplicateOf);
  check("duplicates_nothingWaitsForARetiredCopy", spare.length === 4 && spare.every((row) => !row.waiting && !row.recovery && !row.lastError), spare.map((row) => ({ name: row.name, lastError: row.lastError ?? null, waiting: row.waiting ?? null, recovery: row.recovery ?? null })));
  const refusals = await Promise.all([call("jobs:runNow", { key: KEY, id: copies.consolidate }), call("jobs:setEnabled", { key: KEY, id: copies.consolidate, enabled: true })].map((asked) => asked.then(() => null, (error) => String(error).slice(0, 300))));
  check("duplicates_runAndResumeSayWhyNot", refusals.every((said) => /spare copy of a built-in job/.test(said ?? "")) && !job(copies.consolidate).enabled, refusals);
  // The retired heartbeat's chat read mail and pages from outside: the owner writing there still gets a locked-down turn.
  if (heartbeatChat) await p.exchange(heartbeatChat, "What did you last find?").catch((error) => { notes.retiredHeartbeatChat = String(error).slice(0, 300); });
  const lockedTurn = heartbeatChat ? p.turnsOf(heartbeatChat).at(-1) : undefined;
  check("duplicates_retiredHeartbeatStaysLockedDown", lockedTurn?.status === "done" && /last find/.test(lockedTurn.prompt) && lockedTurn.preparation === true, { status: lockedTurn?.status ?? null, preparation: lockedTurn?.preparation ?? null });

  notes.serverSaid = logs.server.split("\n").filter((line) => /retired a duplicate|no longer offers|no session|caught up/i.test(line)).slice(0, 20);
  notes.runnerSaid = logs.runner.split("\n").filter((line) => /no longer offers|no session/i.test(line)).slice(0, 20);
} catch (error) {
  check("completed", false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 2000));
}
process.exit(await p.finish() ? 0 : 1);
