/**
 * Tail study of how children report back to the chat that started them, from a COPY of the owner's Perry database.
 *
 *   mkdir -p /tmp/cl-db && cp ~/.perry/perry.sqlite* /tmp/cl-db/
 *   bun artifacts/children-lifecycle/study.ts /tmp/cl-db/perry.sqlite > artifacts/children-lifecycle/study.txt
 *   rm -rf /tmp/cl-db
 *
 * Prints no titles or paths: the output is committed to a public repository. Opens the copy read-only and never the live file. Reads every row of: workers, workerEvents, tasks, taskHandoffs,
 * conversations (task chats and engine subagents), codexTurns and runs. Turns and runs are pruned after a few weeks, so
 * turn-start numbers cover only events whose turn is still on record (the count is printed beside each figure).
 */
import { DatabaseSync } from "node:sqlite";

const path = process.argv[2];
if (!path || path.includes("/.perry/")) throw new Error("Pass the path of a copy of perry.sqlite, never the live one.");
// Read-only: the copy is never written.
const db = new DatabaseSync(path, { readOnly: true });
const rows = <T>(table: string): (T & { _id: string; _creationTime: number })[] =>
  db.prepare(`select _id, _creationTime, doc from "doc_${table}"`).all().map((row: any) => ({ ...JSON.parse(row.doc), _id: row._id, _creationTime: row._creationTime }));

// The copy's own "now": the newest row in any table (a worker can be newer than the newest run).
const tables = ["workers", "workerEvents", "tasks", "taskHandoffs", "conversations", "codexTurns", "runs"];
const now = Math.max(...tables.map((table) => (db.prepare(`select max(_creationTime) as at from "doc_${table}"`).get() as unknown as { at: number | null }).at ?? 0));
const workers = rows<{ eventId: string; name: string; result: string; origin?: string; createdAt: number; expiresAt: number }>("workers");
// state: pending (saved, never admitted to a chat), queued (admitted as a turn), unset (admitted, from before states).
const events = rows<{ eventId: string; name: string; conversationId?: string; turnId?: string; receivedAt: number; state?: "pending" | "queued" }>("workerEvents");
const tasks = rows<{ status: string; origin?: string; conversationId?: string; createdAt: number; updatedAt: number; title: string; reported?: string }>("tasks");
const handoffs = rows<{ taskId: string; conversationId: string; outcome: string; state: string; tries: number; runId?: string; createdAt: number; triedAt?: number; settledAt?: number }>("taskHandoffs");
const chats = rows<{ parentConversationId?: string; taskId?: string; providerAgent?: { status: string; runId: string; startedAt: number; updatedAt?: number; finishedAt?: number }; lastMessageAt: number }>("conversations");
const turns = new Map(rows<{ runId: string; conversationId: string; createdAt: number; startedAt?: number; finishedAt?: number; status: string }>("codexTurns").map((turn) => [turn._id, turn]));
const runs = new Map(rows<{ conversationId: string; prompt?: string; startedAt: number; finishedAt?: number; status: string }>("runs").map((run) => [run._id, run]));

const pct = (values: number[], p: number) => {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
};
const human = (ms: number) => !Number.isFinite(ms) ? "n/a" : ms < 1000 ? `${Math.round(ms)} ms` : ms < 120_000 ? `${(ms / 1000).toFixed(1)} s`
  : ms < 7_200_000 ? `${(ms / 60_000).toFixed(1)} min` : ms < 172_800_000 ? `${(ms / 3_600_000).toFixed(1)} h` : `${(ms / 86_400_000).toFixed(1)} d`;
const line = (label: string, values: number[]) =>
  console.log(`${label.padEnd(58)} n=${String(values.length).padStart(4)}  p50=${human(pct(values, 50)).padStart(8)}  p95=${human(pct(values, 95)).padStart(8)}  p99=${human(pct(values, 99)).padStart(8)}  max=${human(Math.max(...values)).padStart(8)}`);
const when = (at: number) => new Date(at).toISOString().slice(0, 16).replace("T", " ");

console.log(`Perry children lifecycle study — database copy as of ${when(now)} UTC\n`);

// ── Workers ─────────────────────────────────────────────────────────────────
// A worker's report is its own event, or the sweep's `<eventId>:lost` when it was found gone. Only one admitted to a
// chat (queued, or from before states) reached its parent; a pending one is saved but still on its way.
const reached = (event: { state?: string }) => event.state !== "pending";
const eventOf = new Map<string, typeof events[number]>();
for (const event of [...events].sort((a, b) => a.receivedAt - b.receivedAt)) {
  const id = event.eventId.replace(/:lost$/, "");
  const known = eventOf.get(id);
  if (!known || (!reached(known) && reached(event))) eventOf.set(id, event);
}
const delivered = workers.filter((worker) => { const event = eventOf.get(worker.eventId); return event && reached(event); });
const onTheWay = workers.filter((worker) => { const event = eventOf.get(worker.eventId); return event && !reached(event); });
const silent = workers.filter((worker) => !eventOf.has(worker.eventId));
console.log(`WORKERS (perry worker register → perry notify): ${workers.length} registered, ${events.length} events, ${delivered.length} delivered to a chat, ${onTheWay.length} saved but not yet admitted`);
line("registration → completion event", delivered.map((worker) => eventOf.get(worker.eventId)!.receivedAt - worker.createdAt));
// A run is reserved (and its startedAt set) when the event is admitted; the turn's own startedAt is when an engine took it.
const startOf = (turnId: string) => turns.get(turnId)?.startedAt;
const turnOfRun = new Map([...turns.values()].map((turn) => [turn.runId, turn]));
const workerQueue = events.flatMap((event) => { const at = event.turnId ? startOf(event.turnId) : undefined; return at === undefined ? [] : [at - event.receivedAt]; });
line("event → parent's follow-up turn started (queue wait)", workerQueue);
// Not measurable, each for its own reason: never admitted to a chat is not a pruned turn.
const unadmitted = events.filter((event) => !reached(event) || !event.turnId).length;
const waitingTurn = events.filter((event) => reached(event) && event.turnId && turns.has(event.turnId) && turns.get(event.turnId)!.startedAt === undefined).length;
const pruned = events.filter((event) => reached(event) && event.turnId && !turns.has(event.turnId)).length;
console.log(`  not measurable: never admitted to a chat ${unadmitted}, turn not started yet ${waitingTurn}, turn pruned ${pruned}`);
const remote = workers.filter((worker) => worker.result.startsWith("/home/"));
console.log(`  remote (result under /home/…): ${remote.length}, of which never delivered: ${remote.filter((worker) => silent.includes(worker)).length}`);
console.log(`  workers with no origin chat: ${workers.filter((worker) => !worker.origin).length}`);
console.log(`\nNEVER DELIVERED: ${silent.length} of ${workers.length} (${(100 * silent.length / workers.length).toFixed(1)}%)`);
const ages = silent.map((worker) => now - worker.createdAt);
line("  age of never-delivered workers", ages);
console.log(`  older than 1 h: ${ages.filter((age) => age > 3_600_000).length}, older than 24 h: ${ages.filter((age) => age > 86_400_000).length}, past their 7-day token expiry: ${silent.filter((worker) => worker.expiresAt <= now).length}`);
for (const worker of silent.sort((a, b) => b.createdAt - a.createdAt).slice(0, 40)) {
  // No names: the output is committed to a public repository.
  console.log(`  - ${when(worker.createdAt)}  age ${human(now - worker.createdAt).padStart(7)}  ${worker.result.startsWith("/home/") ? "remote" : "local"}`);
}
if (silent.length > 40) console.log(`  … ${silent.length - 40} more`);

// ── Background tasks and their child chats ──────────────────────────────────
const taskOf = new Map(tasks.map((task) => [task._id, task]));
const terminal = (status: string) => ["done", "failed", "blocked"].includes(status);
console.log(`\nTASKS (queue_task → task chat → taskHandoffs → parent turn): ${tasks.length} tasks, ${handoffs.length} handoffs`);
const byState = new Map<string, number>();
for (const handoff of handoffs) byState.set(handoff.state, (byState.get(handoff.state) ?? 0) + 1);
console.log(`  handoff states: ${[...byState].map(([state, count]) => `${state}=${count}`).join(", ")}`);
console.log(`  tries: ${[1, 2, 3].map((tries) => `${tries}=${handoffs.filter((handoff) => handoff.tries === tries).length}`).join(", ")}, 0=${handoffs.filter((handoff) => !handoff.tries).length}`);
const firstHandoff = new Map<string, typeof handoffs[number]>();
for (const handoff of [...handoffs].sort((a, b) => a.createdAt - b.createdAt)) if (!firstHandoff.has(handoff.taskId)) firstHandoff.set(handoff.taskId, handoff);
// The task's last change before its first handoff is when it finished; updatedAt moves later, so only use it when not after the handoff.
line("task finished → handoff saved", [...firstHandoff].flatMap(([taskId, handoff]) => {
  const task = taskOf.get(taskId); return task && task.updatedAt <= handoff.createdAt ? [handoff.createdAt - task.updatedAt] : [];
}));
const handoffStart = handoffs.flatMap((handoff) => { const at = handoff.runId ? turnOfRun.get(handoff.runId)?.startedAt : undefined; return at === undefined ? [] : [at - (handoff.triedAt ?? handoff.createdAt)]; });
line("handoff's last delivery try → parent turn started (queue wait)", handoffStart);
line("handoff saved → settled (parent answered)", handoffs.filter((handoff) => handoff.settledAt && handoff.state === "answered").map((handoff) => handoff.settledAt! - handoff.createdAt));
console.log(`  handoffs whose run is pruned (not measurable): ${handoffs.length - handoffStart.length}`);
const unsettled = handoffs.filter((handoff) => handoff.state === "pending" || handoff.state === "waiting");
console.log(`  pending/waiting now (not delivered): ${unsettled.length}${unsettled.length ? ` ages ${unsettled.map((handoff) => human(now - handoff.createdAt)).join(", ")}` : ""}`);
console.log(`  fallback (delivered to the main chat instead): ${handoffs.filter((handoff) => handoff.state === "fallback").length}`);
// Only background tasks (own chat) hand off; start_task tracks work inside the parent's own turn. Handoffs began on this date.
const since = handoffs.length ? Math.min(...handoffs.map((handoff) => handoff.createdAt)) : now;
const withOrigin = tasks.filter((task) => task.origin && task.conversationId && terminal(task.status) && task.updatedAt >= since);
const unreported = withOrigin.filter((task) => !firstHandoff.has(task._id));
console.log(`  background tasks finished since handoffs began (${when(since)}) with an origin chat: ${withOrigin.length}; with no handoff at all: ${unreported.length}`);
for (const task of unreported.slice(0, 15)) console.log(`  - ${when(task.updatedAt)}  ${task.status.padEnd(7)} reported=${task.reported ? "yes" : "no "} chat=${task.conversationId ? "yes" : "no"}`);
const stuck = tasks.filter((task) => task.status === "running" || task.status === "queued");
console.log(`  queued/running now: ${stuck.length}${stuck.length ? ` ages ${stuck.map((task) => human(now - task.updatedAt)).join(", ")}` : ""}`);

const taskChats = chats.filter((chat) => chat.taskId);
console.log(`\nCHILD CHATS: ${taskChats.length} task chats (${taskChats.filter((chat) => chat.parentConversationId).length} with parentConversationId); their completion is the task's handoff above.`);

// ── Engine subagents ────────────────────────────────────────────────────────
const agents = chats.filter((chat) => chat.providerAgent);
console.log(`\nENGINE SUBAGENTS (Claude Agent / Codex spawn_agent, recorded from the runner's trace): ${agents.length}`);
const finished = agents.filter((chat) => chat.providerAgent!.finishedAt);
line("subagent started → finished (as recorded)", finished.map((chat) => chat.providerAgent!.finishedAt! - chat.providerAgent!.startedAt));
const running = agents.filter((chat) => chat.providerAgent!.status === "running");
const orphaned = running.filter((chat) => { const run = runs.get(chat.providerAgent!.runId); return run && run.status !== "running"; });
console.log(`  still "running": ${running.length}, of which the parent run has ended: ${orphaned.length}${orphaned.length ? ` (ages ${orphaned.map((chat) => human(now - (chat.providerAgent!.updatedAt ?? chat.providerAgent!.startedAt))).join(", ")})` : ""}`);

// ── Concurrency, to size the supervision load ───────────────────────────────
const spans = delivered.map((worker) => [worker.createdAt, eventOf.get(worker.eventId)!.receivedAt] as const);
const edges = spans.flatMap(([start, end]) => [[start, 1], [end, -1]] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
let concurrent = 0, peak = 0;
for (const [, step] of edges) peak = Math.max(peak, concurrent += step);
console.log(`\nCONCURRENCY: at most ${peak} delivered workers ran at once; ${workers.filter((worker) => worker.createdAt > now - 86_400_000).length} registered in the last 24 h.`);
const threads = (db.prepare(`select count(*) as n from doc_agentThreads`).get() as unknown as { n: number }).n;
console.log(`AGENT THREADS: ${threads} rows; each is one chat's message history (agentStore.ts), not a child of its own.`);
