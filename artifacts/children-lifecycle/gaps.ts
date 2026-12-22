/**
 * The gaps the first round of children-lifecycle left open (failure-cases.md, 27 to 32), end to end: a fresh Perry
 * from the production build (`pnpm build` first) with a temp PERRY_HOME, its own port and the real runner, Grok Build
 * played by ../engine-acp/fake-agent.ts and Codex given an empty home, so no model is called. Workers are `sh`.
 *
 *   bun artifacts/children-lifecycle/gaps.ts artifacts/children-lifecycle/gaps
 *
 *   contactTask_*     a task queued from a contact's chat fails with no computer to run it; its report goes to the
 *                     owner's main chat, fails three tries there and waits in Needs you, which must say why (the chat
 *                     that queued it was NOT deleted). Once a computer is back and the report is answered there, it
 *                     must leave Needs you.
 *   noSupervisor_*    `perry worker run` cannot start any supervisor (Perry's workers folder is a file): the chat that
 *                     asked must hear the worker failed at once, not at its token's expiry seven days later.
 *   deletedQueued_*   a worker ends while its parent is busy (one reply running, the owner's next message queued), so
 *                     its report waits in line; then the owner stops that chat (Delete refuses a busy one) and
 *                     deletes it. The report, never answered, must reach the main chat and Needs you.
 *
 * Writes <out>/result.json. Stops every process that names this run's home, and deletes it.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";
import { stopAll } from "./ours";

const outDir = process.argv[2] ?? join(REPO, "artifacts", "children-lifecycle", "gaps");
for (const name of ["OPENAI_API_KEY", "CODEX_API_KEY", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "XAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"]) delete process.env[name];
let grokHome = "";
const p = await perry({
  name: "children-gaps", outDir, engine: "grok",
  runnerEnv: (home) => {
    grokHome = join(home, "fake-grok");
    for (const dir of [grokHome, join(home, "codex-empty")]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(grokHome, "grok-signed-in"), "yes");
    return {
      PERRY_GROK_COMMAND: `"${process.execPath}" "${FAKE_AGENT}" --profile grok`, FAKE_ACP_HOME: grokHome,
      CODEX_HOME: join(home, "codex-empty"), CLAUDE_CONFIG_DIR: join(home, "claude-empty"),
      PERRY_OPENCODE_COMMAND: JSON.stringify(join(home, "missing-opencode")), PERRY_ANTIGRAVITY_RELEASE: join(home, "no-antigravity.json"),
    };
  },
});
const { BASE, KEY, home, call, check, notes, until, rows, logs } = p;
const port = new URL(BASE).port;
type Row = Record<string, any> & { _id: string };
type Inbox = Array<{ kind: string; id: string; title: string; text: string; chatId?: string }>;
const inbox = () => call<Inbox>("dashboard:getInbox", { key: KEY });
const one = (table: string, id: string) => rows(table).find((row) => row._id === id);
const mainChat = () => rows("conversations").find((row) => row.channel === "web" && row.externalId === "dashboard");

/** `perry worker run`, as an engine's shell would type it on this Perry's computer. */
function cli(args: string[]): Promise<{ code: number | null; output: string; ms: number }> {
  const started = Date.now();
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [join(REPO, "scripts", "perry.ts"), ...args], { cwd: home,
      env: { ...process.env, PERRY_HOME: home, PERRY_PORT: port, DASHBOARD_KEY: KEY }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; }); child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("error", fail); child.on("exit", (code) => done({ code, output, ms: Date.now() - started }));
  });
}
const newChat = async (title: string) => { const id = await call<string>("dashboard:createChat", { key: KEY }); await call("dashboard:renameChat", { key: KEY, id, title }); return id; };

const startRunner = async () => {
  const connected = () => logs.runner.split("connected.").length - 1;
  const before = connected();
  p.start("runner");
  await until(() => connected() > before, "the runner to connect", 150);
  await until(async () => (await p.computers()).some((item) => item.online && item.engines.some((engine) => engine.kind === "grok" && engine.signedIn)), "the runner with Grok signed in", 150);
};

try {
  p.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server to start", 120);

  // ── A task queued from a contact's chat, with no computer to run it ─────────────────────────────────────────
  const contact = await call<{ contactId: string }>("contacts:record", { channel: "whatsapp", chatId: "15550100@s.whatsapp.net", kind: "person",
    from: { name: "A contact", handle: "+15550100" }, text: "Could you look into flights?", addressed: true });
  const thread = await call<string>("agentStore:createThread", {});
  const contactChat = await call<string>("conversations:create", { channel: "whatsapp", externalId: "15550100@s.whatsapp.net", threadId: thread, contactId: contact.contactId, title: "A contact" });
  const taskId = await call<string>("tasks:queue", { title: "Flight options for the contact", prompt: "Find three flight options.", origin: contactChat });
  // No computer: the task fails, its report goes to the owner's main chat and fails there three times.
  await until(() => rows("taskHandoffs").some((row) => row.taskId === taskId && row.state === "waiting"), "the contact task's report to wait after three tries", 240);
  const waiting = rows("taskHandoffs").find((row) => row.taskId === taskId)!;
  const listed = (await inbox()).find((item) => item.id === waiting._id);
  notes.contactTask_waiting = { state: waiting.state, tries: waiting.tries, toMainChat: waiting.conversationId === mainChat()?._id, inbox: listed?.text };
  check("contactTask_waiting: its report went to the main chat, failed three tries and is in Needs you", Boolean(listed) && waiting.conversationId === mainChat()?._id);
  check("contactTask_waitingText: Needs you does not say the contact's chat was deleted", Boolean(listed) && !/deleted/i.test(listed!.text));

  // ── No supervisor can start ──────────────────────────────────────────────────────────────────────────────────
  const workers = join(home, "workers");
  rmSync(workers, { recursive: true, force: true });
  writeFileSync(workers, "a file where Perry's workers folder should be\n");
  const brokenChat = await newChat("Worker that cannot start");
  const broken = await cli(["worker", "run", "--name", "Cannot start", "--result", join(home, "cannot-start.md"), "--chat", brokenChat, "--", "sh", "-c", "echo never runs"]);
  const brokenEnd = Date.now();
  rmSync(workers, { force: true });
  const brokenWorker = rows("workers").find((row) => row.name === "Cannot start");
  let brokenEvent: Row | undefined;
  await until(() => (brokenEvent = rows("workerEvents").find((row) => row.eventId === brokenWorker?.eventId)) !== undefined, "a report of the failed start", 15).catch(() => {});
  notes.noSupervisor = { exit: broken.code, cliMs: broken.ms, said: broken.output.trim().split("\n").slice(-2), worker: brokenWorker && { state: brokenWorker.state, pid: brokenWorker.pid },
    event: brokenEvent && { outcome: brokenEvent.outcome, state: brokenEvent.state, chat: brokenEvent.conversationId === brokenChat, receivedBeforeCliExitMs: brokenEnd - brokenEvent.receivedAt } };
  check("noSupervisor_cli: perry worker run says the worker did not start", broken.code !== 0 && /not started/i.test(broken.output));
  check("noSupervisor_reported: its chat is told at once the worker failed, and the worker is not left running",
    brokenEvent?.outcome === "failed" && brokenEvent.conversationId === brokenChat && brokenWorker?.state === "failed");

  // ── A computer again: the contact task's report is answered in the main chat ──────────────────────────────────
  await startRunner();
  await call("tasks:resumeHandoffs", {});
  await until(() => ["answered", "fallback"].includes(one("taskHandoffs", waiting._id)?.state), "the contact task's report to be answered", 180);
  await sleep(1500);
  const answered = one("taskHandoffs", waiting._id)!;
  const stillListed = (await inbox()).find((item) => item.id === waiting._id);
  notes.contactTask_answered = { state: answered.state, escalated: answered.escalatedAt !== undefined, inbox: stillListed?.text };
  check("contactTask_answered: answered in the main chat, where a contact's task reports, it leaves Needs you", answered.state === "answered" && !stillListed);

  // ── A worker's report queued behind a busy parent, then the parent is deleted ────────────────────────────────
  const busyChat = await newChat("Busy parent, then deleted");
  await call("dashboard:sendChat", { key: KEY, id: busyChat, text: "QUIET 90" });
  await until(() => p.turnsOf(busyChat).some((turn) => turn.status === "running"), "the parent's reply to start", 60);
  await call("dashboard:sendChat", { key: KEY, id: busyChat, text: "And then this, the owner's next message" });
  const result = join(home, "queued-result.md");
  const launched = await cli(["worker", "run", "--name", "Ends while its parent is busy", "--result", result, "--chat", busyChat, "--", "sh", "-c", `echo 'the queued result' > ${JSON.stringify(result)}`]);
  if (launched.code !== 0) throw new Error(`worker run failed: ${launched.output}`);
  const eventId = JSON.parse(launched.output.slice(launched.output.indexOf("{"))).eventId as string;
  const queued = () => rows("workerEvents").find((row) => row.eventId === eventId);
  await until(() => queued()?.state === "queued", "the report to be admitted behind the busy parent", 30);
  const before = queued()!;
  const reportTurn = before.turnId ? one("codexTurns", before.turnId) : undefined;
  notes.deletedQueued_before = { state: before.state, turnStatus: reportTurn?.status ?? "(a steer)", inChat: before.conversationId === busyChat };
  // Delete refuses a busy chat, so the owner stops it first: the reply, their queued message and the report with them.
  await call("dashboard:stopChat", { key: KEY, id: busyChat });
  await until(async () => { try { await call("dashboard:deleteChat", { key: KEY, id: busyChat }); return true; } catch { return false; } }, "the stopped chat to be deleted", 60);
  await until(() => { const now = queued(); return now?.state === "queued" && now.conversationId !== busyChat; }, "the report to reach another chat", 30).catch(() => {});
  const after = queued()!;
  const report = (await inbox()).find((item) => item.id === after._id);
  const mainTurn = after.turnId ? one("codexTurns", after.turnId) : undefined;
  notes.deletedQueued_after = { state: after.state, toMainChat: after.conversationId === mainChat()?._id, mainTurn: mainTurn && { hidden: mainTurn.hidden, mentions: mainTurn.prompt.includes("the queued result") }, inbox: report?.text };
  check("deletedQueued_delivered: deleting the busy parent sends the waiting report to the main chat", after.conversationId === mainChat()?._id && after.state === "queued" && Boolean(mainTurn?.prompt.includes("the queued result")));
  check("deletedQueued_needsYou: and Needs you says its chat was deleted", Boolean(report && /deleted/i.test(report.text)));
} catch (error) {
  check("run", false, String(error instanceof Error ? error.stack : error));
  notes.serverLog = logs.server.split("\n").slice(-40);
} finally {
  // Every process naming this run's home (its server, runner, supervisors and workers, recorded or not), then the rest.
  notes.stoppedProcesses = await stopAll(home);
  const passed = await p.finish();
  if (existsSync(home)) rmSync(home, { recursive: true, force: true });
  process.exit(passed ? 0 : 1);
}
