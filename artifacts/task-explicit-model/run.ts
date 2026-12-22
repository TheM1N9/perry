/**
 * Issue #345, end to end: a background task given a model never changes engine. A fresh Perry from the production
 * build (`pnpm build` first) with a temp PERRY_HOME, its own port and the real runner (../engine-acp/harness.ts):
 * Claude Code is ../scheduled-jobs/fake-claude.mjs (its plan's windows from usage.json), Grok Build is
 * ../engine-acp/fake-agent.ts, Codex has an empty home. No model is called.
 *
 *   pnpm build && bun artifacts/task-explicit-model/run.ts artifacts/task-explicit-model/out   (out/ is ignored; result.json beside this file is the last run)
 *
 * Ways it could fail, written down before the checks:
 *   1. waits_*   A task picked for Claude, model and all, queued while Claude is past the 90% background cap with a
 *                reported reset, moves to Grok (which has room) and runs there; or it fails at once instead of
 *                waiting; or it waits without saying until when.
 *   2. fails_*   A task picked for Grok, which refuses it for its plan's limit and reports no reset (Grok reports
 *                no windows), is carried on on Claude; or it waits an hour and tries again forever; or it fails
 *                without saying that it was kept off other engines because a model was picked for it.
 *   3. ran_*     The task's record says what was asked for, not what ran: no engine and model of the turn that ran,
 *                or one that disagrees with the runner's own run, or status_report does not show it.
 *   4. queued_*  A task waiting in the queue (here, for Claude's reset) refuses the owner: resume_task returns false
 *                and steer_task throws with no way forward, so the owner's words are lost ("also seen" in #345).
 *                Or resume_task takes them but they never reach the task's next turn.
 *                The same for a task waiting for one of the two task slots (queuedSlots_*), as the four tasks of 3 Nov did.
 *   5. Unpicked work still moves as before: a task with no model picked goes to Grok while Claude is past its cap.
 */
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";

const outDir = process.argv[2] ?? join(REPO, "artifacts", "task-explicit-model", "out");
const FAKE_CLAUDE = join(REPO, "artifacts", "scheduled-jobs", "fake-claude.mjs");
for (const name of ["OPENAI_API_KEY", "CODEX_API_KEY", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "XAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"]) delete process.env[name];

let claudeHome = "", grokHome = "";
const p = await perry({
  name: "task-explicit-model", outDir, engine: "claude",
  runnerEnv: (home) => {
    claudeHome = join(home, "fake-claude"); grokHome = join(home, "fake-grok");
    const bin = join(home, "bin");
    for (const dir of [claudeHome, grokHome, bin, join(home, "codex-empty"), join(home, "claude-config")]) mkdirSync(dir, { recursive: true });
    if (!existsSync(join(bin, "claude"))) symlinkSync(FAKE_CLAUDE, join(bin, "claude"));
    writeFileSync(join(grokHome, "grok-signed-in"), "yes");
    return {
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`, FAKE_CLAUDE_HOME: claudeHome, CLAUDE_CONFIG_DIR: join(home, "claude-config"),
      PERRY_GROK_COMMAND: `"${process.execPath}" "${FAKE_AGENT}" --profile grok`, FAKE_ACP_HOME: grokHome,
      CODEX_HOME: join(home, "codex-empty"), PERRY_OPENCODE_COMMAND: JSON.stringify(join(home, "missing-opencode")),
      PERRY_ANTIGRAVITY_RELEASE: join(home, "no-antigravity.json"),
    };
  },
});
const { BASE, KEY, call, check, notes, until, rows, logs, computers } = p;
type Row = Record<string, any> & { _id: string };
const task = (id: string) => rows("tasks").find((row) => row._id === id) as Row;
const runsOfTask = (id: string) => { const chat = task(id)?.conversationId; return chat ? rows("runs").filter((run) => run.conversationId === chat) : []; };
/** The turns its chat ran, with the engine each ran on (Perry's own record, beside the runner's run). */
const turnsOfTask = (id: string) => { const chat = task(id)?.conversationId; return chat ? rows("codexTurns").filter((turn) => turn.conversationId === chat) : []; };
const ranOn = (id: string, engine: string) => turnsOfTask(id).some((turn) => turn.engine === engine && turn.startedAt !== undefined);

const realRunner = () => rows("runners").find((row) => !row.revoked)!;
const claudeWeekly = () => realRunner()?.usage?.claude?.limits?.windows?.find((window: Row) => window.id === "seven_day")?.usedPercent;
async function claudeUsage(weekly: number) {
  writeFileSync(join(claudeHome, "usage.json"), JSON.stringify({ five_hour: 10, seven_day: weekly, resetsInHours: 3 }));
  let asked = 0;
  await until(async () => {
    if (Date.now() - asked > 12_000) { asked = Date.now(); await call("usage:requestRefresh", { key: KEY }); }
    return claudeWeekly() === weekly;
  }, `Claude's weekly use to read ${weekly}%`, 120);
}

try {
  p.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server to start", 120);
  const connected = () => logs.runner.split("connected.").length - 1;
  p.start("runner");
  await until(() => connected() > 0, "the runner to connect", 150);
  await until(async () => (await computers()).some((item) => item.online && ["claude", "grok"].every((kind) => item.engines.some((engine) => engine.kind === kind && engine.signedIn))), "Claude and Grok signed in", 150);
  const models = await call<Array<{ id: string; engine: string }>>("models:list", {});
  const claudeModel = models.find((model) => model.engine === "claude" && model.id !== "default")?.id ?? "claude-fake-haiku";
  const grokModel = models.find((model) => model.engine === "grok")?.id;
  notes.models = { claudeModel, grokModel };
  const main = await call<string>("dashboard:createChat", { key: KEY });

  // ── 3. What ran is recorded (Claude has room) ────────────────────────────────────────────────────────────
  await claudeUsage(10);
  const plain = await call<string>("tasks:queue", { title: "Picked model, room to run", prompt: "Say hello.", origin: main, pick: { engine: "claude", model: claudeModel } });
  await until(() => ["done", "blocked", "failed"].includes(task(plain)?.status), "the first task to finish", 180);
  const ran = task(plain);
  const lastRun = runsOfTask(plain).sort((a, b) => a.startedAt - b.startedAt).at(-1);
  const snapshot = await call<{ tasks: Row[] }>("work:snapshot", { taskId: plain });
  const reported = snapshot.tasks.find((row) => row.id === plain);
  notes.ran = { status: ran.status, route: ran.route && { engine: ran.route.engine, model: ran.route.model }, ran: ran.ran, runModel: lastRun?.model, statusReport: reported && { ranOn: reported.ranOn, picked: reported.picked } };
  // The runner's own label for the run ("claude/<model> · <effort>") is what ran; the task's record must agree with it.
  const ranLabel = String(lastRun?.model ?? "").split(" · ")[0];
  check("ran_record: the task records the engine and model its turn actually ran on, as the runner reported it", ran.ran?.engine === "claude" && ranLabel === `claude/${ran.ran.model}`);
  check("ran_statusReport: status_report shows what it ran on beside what was picked", reported?.ranOn === ranLabel && reported?.picked === `claude/${claudeModel}`);

  // ── 4b. A task queued behind the two that may run at once (tasks.ts RUNNING_TASKS), as on 3 Nov ─────────────
  const busy = await Promise.all([1, 2].map((n) => call<string>("tasks:queue", { title: `Long task ${n}`, prompt: "LINGER 40", origin: main, pick: { engine: "grok" } })));
  await until(() => busy.every((id) => task(id)?.status === "running"), "two tasks to run", 60);
  const third = await call<string>("tasks:queue", { title: "Third task, in line", prompt: "Write the THIRD-TASK report.", origin: main, pick: { engine: "grok" } });
  await sleep(2000);
  const inLine = task(third).status;
  const resumedThird = await call<boolean>("tasks:resume", { id: third, answer: "Add the SLOT-UPDATE section.", conversationId: main }).catch((error) => String(error));
  let steeredThird: string;
  try { steeredThird = `accepted ${await call<string>("tasks:steer", { id: third, text: "And the SLOT-STEER section.", requestId: "slot-update-1", conversationId: main })}`; }
  catch (error) { steeredThird = String(error instanceof Error ? error.message : error); }
  await until(() => ["done", "blocked", "failed"].includes(task(third)?.status), "the third task to run once a slot frees", 180).catch(() => {});
  const thirdTurns = turnsOfTask(third);
  notes.queuedSlots = { inLine, resumed: resumedThird, steered: steeredThird.slice(0, 300), status: task(third).status, sawUpdate: thirdTurns.some((turn) => turn.prompt.includes("SLOT-UPDATE")) };
  check("queuedSlots_resume: a task waiting for a free slot takes the owner's words with resume_task", inLine === "queued" && resumedThird === true);
  check("queuedSlots_steer: steer_task on it says to use resume_task instead of refusing with no way forward", /resume_task/.test(steeredThird));
  check("queuedSlots_delivered: when a slot frees it runs with the owner's words", thirdTurns.some((turn) => turn.prompt.includes("SLOT-UPDATE")));

  // ── 1. Claude past the background cap, with a reported reset ────────────────────────────────────────────────
  await claudeUsage(95);
  const waiting = await call<string>("tasks:queue", { title: "Picked model, past its cap", prompt: "Write the WAITING-TASK report.", origin: main, pick: { engine: "claude", model: claudeModel } });
  // 5. and a task with no model picked, queued alongside, which may move.
  const free = await call<string>("tasks:queue", { title: "No model picked", prompt: "Write the FREE-TASK report.", origin: main });
  await until(() => task(waiting)?.waiting || task(waiting)?.route?.engine === "grok" || ["done", "failed"].includes(task(waiting)?.status), "the picked task to be routed", 120);
  await sleep(8000);
  const held = task(waiting);
  notes.waits = { status: held.status, waiting: held.waiting, route: held.route && { engine: held.route.engine, movedFrom: held.route.movedFrom?.engine }, ranOnGrok: ranOn(waiting, "grok") };
  check("waits_kept: a task with a picked model is not moved to Grok while Claude is past its cap", !ranOn(waiting, "grok") && held.route?.engine !== "grok");
  check("waits_untilReset: it waits in the queue for Claude's reported reset, and says when", held.status === "queued" && held.waiting?.until > Date.now() + 2 * 3_600_000 && /reset/i.test(held.waiting?.why ?? ""));
  await until(() => task(free)?.route?.engine === "grok" || ["done", "failed"].includes(task(free)?.status), "the unpicked task to be routed", 120).catch(() => {});
  notes.unpicked = { status: task(free).status, route: task(free).route?.engine };
  check("unpicked_moves: a task with no model picked still moves to Grok, as before", task(free).route?.engine === "grok");

  // ── 4. The queued task takes the owner's words ─────────────────────────────────────────────────────────────
  // steer_task first: resume_task routes it again at once, and for that moment it is not in line.
  let steered: string;
  try { steered = `accepted ${await call<string>("tasks:steer", { id: waiting, text: "And the STEERED-UPDATE section.", requestId: "queued-update-1", conversationId: main })}`; }
  catch (error) { steered = String(error instanceof Error ? error.message : error); }
  const resumed = await call<boolean>("tasks:resume", { id: waiting, answer: "Also include the QUEUED-UPDATE section.", conversationId: main }).catch((error) => String(error));
  await sleep(3000);
  const after = task(waiting);
  notes.queued = { resumed, steered: steered.slice(0, 300), status: after.status, waiting: Boolean(after.waiting), answer: after.answer?.slice(0, 300) };
  check("queued_resume: resume_task takes the owner's words for a task waiting in the queue", resumed === true && after.status === "queued" && /QUEUED-UPDATE/.test(after.answer ?? ""));
  check("queued_steer: steer_task does not dead-end: it says to use resume_task, which takes it", /resume_task/.test(steered));
  // Claude has room again: resumed once more ("go ahead now"), it runs on Claude, with the owner's words.
  await claudeUsage(10);
  const again = await call<boolean>("tasks:resume", { id: waiting, answer: "Claude has room again: go ahead now.", conversationId: main }).catch((error) => String(error));
  await until(() => ["done", "blocked", "failed"].includes(task(waiting)?.status), "the waited task to run", 180).catch(() => {});
  const done = task(waiting);
  const delivered = turnsOfTask(waiting).filter((turn) => turn.prompt.includes("QUEUED-UPDATE"));
  notes.queuedRan = { again, status: done.status, ran: done.ran, turns: delivered.map((turn) => turn.engine) };
  check("queued_delivered: once Claude has room it runs on Claude, with the owner's words", done.ran?.engine === "claude" && delivered.some((turn) => turn.engine === "claude") && !ranOn(waiting, "grok"));

  // ── 2. Grok refuses for its limit and reports no reset ─────────────────────────────────────────────────────
  if (grokModel) {
    writeFileSync(join(grokHome, "grok-limited"), "yes");
    const refused = await call<string>("tasks:queue", { title: "Picked Grok, refused", prompt: "Write the GROK-PICKED report.", origin: main, pick: { engine: "grok", model: grokModel } });
    await until(() => task(refused)?.status === "failed" || ranOn(refused, "claude") || task(refused)?.route?.engine === "claude" || (task(refused)?.waiting && task(refused).recovery), "the Grok task to be refused", 180).catch(() => {});
    await sleep(5000);
    const now = task(refused);
    notes.fails = { status: now.status, error: now.error, route: now.route?.engine, waiting: now.waiting, ranOnClaude: ranOn(refused, "claude") };
    check("fails_kept: refused by Grok for its limit, it is not carried on on Claude", !ranOn(refused, "claude") && now.route?.engine !== "claude");
    check("fails_said: with no reset reported, it fails saying it was kept on Grok because a model was picked", now.status === "failed" && /picked/i.test(now.error ?? "") && /Grok/.test(now.error ?? ""));
  } else check("fails_grokModel: Grok lists a model", false);
} catch (error) {
  check("run", false, String(error instanceof Error ? error.stack : error));
  notes.serverLog = logs.server.split("\n").slice(-30);
} finally {
  process.exit(await p.finish() ? 0 : 1);
}
