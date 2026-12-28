import { v } from "convex/values";
import { pendingOwnerQuestions } from "./questions";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { assertDashboardKey } from "./lib/auth";
import { describeStep } from "./lib/activity";
import { ENGINES, type EngineKind } from "./lib/engines";
import { turnHealth } from "./lib/turn-health";
import { citedMemories } from "../lib/reply-text";
import { APPROVAL_TTL_MS, isPendingForOwner } from "./approvals";
import { STOPPED } from "./codex";
import { QUIET } from "./jobs";
import { boardLink } from "../lib/board-links";
import { dependenciesOf, type TaskDependency } from "./tasks";
import { approvalQuestion, approvalWhat } from "./taskDecisions";
import { byQueuePosition, MAX_QUEUED_PER_CHAT } from "./queue";
import { pausedAt } from "./pause";
import { isSettled } from "./settle";
import { turnForRun } from "./lib/run-turn";
import { handle } from "./lib/sync";
import { askOf, clip, isGarbled, isJargon, isYesNo, plainLine, plainReason, SYSTEM_PROMPT, withoutNotes } from "./lib/plain";

/**
 * The Board (issue #363): what Perry is doing, read from what it already
 * keeps. Each piece of work is a thread (a background task, a schedule, the
 * heartbeat, a page watch, or one turn of a chat), filed in a channel by its
 * kind and its project, with who holds it (engine, model, computer), how it
 * stands, and a feed of what it did. Nothing here writes; answering and
 * approving stay on the pages that already do them.
 */

/** `review`: a result saved and waiting for the owner to accept it or ask for changes; `blocked` is only what is held up. */
export type BoardStatus = "queued" | "working" | "waiting" | "review" | "blocked" | "done" | "failed";
export type BoardKind = "chat" | "task" | "job" | "heartbeat" | "watch" | "goal" | "agent";
export type BoardHolder = { engine?: EngineKind; model?: string; machine?: string };
/**
 * What the owner is asked, as they read it: one plain question (no ids, paths, tool names or JSON), the full text the
 * agent wrote as its details, and whether a Yes and a No answer it.
 */
export type BoardAsk = { question: string; details?: string; yesNo?: boolean;
  /** An approval that expired: answered with Ask again or Drop. */
  expired?: true;
  /** Its words ran together, so it can't be answered with a Yes or a No. */
  garbled?: true };
/** Why something failed, in a sentence, and the one next step that would help. */
export type BoardFix = { reason: string; action: "retry" | "run" | "chat" | "open" };

export type BoardThread = {
  /** "<kind>:<id>": task:…, job:…, run:… (a chat turn) or watch:…. */
  id: string;
  kind: BoardKind;
  title: string;
  /** What it was asked to do. */
  ask: string;
  status: BoardStatus;
  /** The status as its own page words it: "Needs you", "Paused", "Stopped". */
  label: string;
  holder?: BoardHolder;
  startedAt: number;
  /** A running task's: when the turn at work now started, since `startedAt` is when it was asked for. */
  runningSince?: number;
  updatedAt: number;
  /** Set once it is over, for how long it took. */
  finishedAt?: number;
  /** The step it is on, or how it ended, in a line. */
  now?: string;
  /** What a task stopped to ask the owner, answered on its own page: the agent's own words. */
  question?: string;
  /** That question as the owner reads it. */
  need?: BoardAsk;
  /** A failure's reason and next step; every failed thread has one. */
  fix?: BoardFix;
  /** Perry's own upkeep (heartbeat, summaries, memory, its own initiatives): kept off the owner's work, in health. */
  system?: true;
  /** A chat's: how many turns it has had; the board lists a chat once, as its latest turn. */
  turns?: number;
  /** A goal's milestones reached, the next one to try, and, when it has not moved for days, how long. */
  progress?: { done: number; total: number; idleDays?: number; next?: string };
  /** The agent's own title, when the board shows the owner's ask instead because it read as shorthand. */
  agentTitle?: string;
  /** A result ready for review: the version Accept and Ask for changes answer, so a stale click cannot resolve a newer one. */
  reviewVersion?: string;
  /** A queued task's place in line: 1 is next. Tasks start oldest first. */
  inLine?: number;
  dependencies?: TaskDependency[];
  /** When a schedule runs next, while it is on and runs by the clock. */
  nextAt?: number;
  projectId?: Id<"projects">;
  chatId?: Id<"conversations">;
  /** A tracked plan's origin is for review, not evidence of its own executing agent. */
  sourceChatId?: Id<"conversations">;
  /** A background task has a turn that can accept an owner update right now. */
  canSteer?: boolean;
  /** A sub-agent's: the thread whose turn started it (a chat turn, a task or a schedule), which it is listed under. */
  parent?: string;
  /** Its address on the Board: its channel, with it open. */
  href: string;
};

export type BoardVerb = "queued" | "started" | "posted" | "asked" | "approval" | "finished" | "failed" | "stopped" | "fired";
/** `status`: how its thread stood with this event, where the event says so (a failure is failed for good). */
export type BoardEvent = {
  id: string; thread?: string; at: number; verb: BoardVerb; status?: BoardStatus; text?: string; machine?: string; href?: string;
  /** A sub-agent's event, told on its parent's thread: the agent's own thread and title. */
  agent?: { id: string; title: string };
};

/**
 * Something waiting on the owner: an approval a computer asked for, or a task's question. Each names the thread it
 * holds up, which the board then leaves out of its list, so the item is shown once.
 */
export type BoardWaiting = {
  id: string; kind: "approval" | "question"; text: string; where?: string; thread?: string; href: string; at: number;
  /** The text is a command, shown as code. */
  command?: boolean;
  /** The question as the owner reads it, with the text as its details. */
  need: BoardAsk;
  /** The same question asked more than once (an approval that expired and came back): shown once, with how many. */
  count?: number;
  /** A task's question: its task and decision's version, then those of any copies answered with it. */
  also?: Array<{ id: Id<"tasks">; version?: string }>;
};

export type BoardView = {
  weeklyReviews?: number;
  threads: BoardThread[];
  waiting: BoardWaiting[];
  events: BoardEvent[];
  projects: Array<{ id: Id<"projects">; name: string }>;
  machines: Array<{ name: string; online: boolean }>;
};

/**
 * A thread's feed, oldest first. A turn's own steps, updates and files are the
 * chat's timeline of it (dashboard.getRunSteps), read where it is shown.
 */
export type FeedItem =
  | {
    kind: "run"; id: string; runId: Id<"runs">; at: number; holder?: BoardHolder; status: BoardStatus; label: string; endedAt?: number;
    route?: Doc<"runs">["route"];
    /** Its reply, when the thread ends with it as the result: the timeline leaves it out rather than say it twice. */
    omit?: string;
    /** In a chat, the owner's message it answers. */
    ask?: string;
  }
  | { kind: "update"; id: string; at: number; text: string }
  | { kind: "said"; id: string; at: number; text: string }
  | { kind: "approval"; id: string; at: number; text: string; href: string }
  | { kind: "question"; id: string; at: number; text: string; href: string }
  /** `reply`: a chat turn's answer, rather than a task's or a schedule's result. */
  | { kind: "result"; id: string; at: number; text: string; reply?: true }
  /** `step`: the last thing it did before it failed, so a failure says where without opening its steps. */
  | { kind: "error"; id: string; at: number; text: string; step?: string };

export type ThreadView = {
  thread: BoardThread; plan?: Doc<"tasks">["plan"]; feed: FeedItem[];
  task?: Doc<"tasks">;
  /** The same expired request asked by other tasks, which the Board shows as one: answered with it. */
  copies?: Array<{ id: Id<"tasks">; version: string }>;
  /** A parent's sub-agents, oldest first. */
  agents?: BoardThread[];
  /** A sub-agent's: the thread it belongs to, and what it has written so far (its output, once it is over). */
  parent?: { id: string; title: string; holder?: BoardHolder; /** The chat whose turn started it, which has its files. */ chatId: Id<"conversations"> };
  output?: string;
  /** A sub-agent's own steps: those of its parent's run tagged with it (dashboard.getRunSteps with `agent`). */
  steps?: { runId: Id<"runs">; agent: string };
};

/** Chat turns read for the board: enough for a few days of an active owner. */
const RUNS = 120;
/** Tasks that are over, newest first, beside every one still going. */
const ENDED_TASKS = 30;
/** Events on the rail. */
const EVENTS = 150;
/** Turns of a task, and runs of a schedule, a thread's feed shows. */
const TASK_RUNS = 6;
const JOB_RUNS = 3;
/** A run with no turn behind it this long after it started was cut off (a restart mid-turn). */
const ORPHAN_MS = 30 * 60_000;
const ONLINE_MS = 90_000;
/** Sub-agents read under one chat: a turn rarely starts more than a handful. */
const AGENTS = 50;

/** Waits for the owner's answer now, rather than later. */
const isAsking = (task: Doc<"tasks">, now: number) => task.status === "blocked" && Boolean(task.question) && (task.decision?.snoozedUntil ?? 0) <= now;

/** A text's first line as plain words, for a one-line summary: Markdown's marks and a link's address left out. */
const firstLine = (text: string | undefined, max = 160) => {
  const line = plainLine(withoutNotes(text ?? "").trim().split("\n").find((part) => part.trim()) ?? "");
  return clip(line, max) || undefined;
};
/** A question as the owner reads it. */
const needOf = (text: string): BoardAsk => {
  const ask = askOf(text);
  // Words run together can't be agreed to, so no client offers Yes and No for them. A name in code is one word, however it is written.
  return { ...ask, ...(isGarbled(askOf(text.replace(/`[^`\n]+`/g, "code")).question) ? { garbled: true as const } : isYesNo(ask.question) ? { yesNo: true } : {}) };
};
const DAY = 86_400_000;
/** A goal still active with nothing reached for this long gets a nudge and a next step. */
const IDLE_GOAL_DAYS = 7;
/** Why a failure happened when it did not say: never an empty line. */
const NO_REASON = "It stopped without saying why.";
/** The owner's own words that started some work, when Perry did not write them itself. */
const ownersWords = (prompt: string | undefined) => prompt && !SYSTEM_PROMPT.test(prompt) ? firstLine(prompt, 90) : undefined;
/** The newest event of each thread (or of an approval with none), newest first. */
function latestEach(events: BoardEvent[]): BoardEvent[] {
  const seen = new Set<string>();
  return [...events].sort((a, b) => b.at - a.at).filter((event) => {
    const key = event.thread ?? event.id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Whether a watch's last observation is the one that fired it: each check keeps only its own, and a firing stays. */
const firedOn = (monitor: Doc<"monitors">) => monitor.firedAt !== undefined && Math.abs((monitor.lastCheckedAt ?? 0) - monitor.firedAt) < 1_000;
const PLACE: Record<FeedItem["kind"], number> = { run: 0, update: 1, said: 1, approval: 1, question: 2, result: 2, error: 2 };
const CONDITION: Record<Doc<"monitors">["condition"], string> = { change: "when anything changes", contains: "when it contains", price_below: "when the price drops below" };

/** What the board reads once per query and looks up many times. */
function loader(ctx: QueryCtx, now: number) {
  const chats = new Map<Id<"conversations">, Promise<Doc<"conversations"> | null>>();
  const turns = new Map<Id<"runs">, Promise<Doc<"codexTurns"> | null>>();
  let runners: Promise<Map<Id<"runners">, Doc<"runners">>> | undefined;
  let asking: Promise<Doc<"approvals">[]> | undefined;
  let questions: Promise<Doc<"userQuestions">[]> | undefined;
  const nativeQuestions = () => questions ??= pendingOwnerQuestions(ctx);
  const chat = (id: Id<"conversations"> | undefined) => {
    if (!id) return Promise.resolve(null);
    if (!chats.has(id)) chats.set(id, ctx.db.get(id));
    return chats.get(id)!;
  };
  const turnOf = (runId: Id<"runs">) => {
    if (!turns.has(runId)) turns.set(runId, turnForRun(ctx, runId));
    return turns.get(runId)!;
  };
  /**
   * Whether a run is a message that joined a reply already running (codex.enqueueTurn's steer), not a turn of its own:
   * that reply stays the chat's item, with its prompt, start and engine, however the two end.
   */
  const joinedRuns = new Map<Id<"runs">, Promise<boolean>>();
  const joined = (runId: Id<"runs">) => {
    if (!joinedRuns.has(runId)) {
      joinedRuns.set(runId, ctx.db.query("codexSteers").withIndex("by_run", (q) => q.eq("runId", runId)).first().then((steer) => Boolean(steer) && steer!.status !== "queued"));
    }
    return joinedRuns.get(runId)!;
  };
  /**
   * Whether a run was stopped before its turn ever started: a message queued behind a reply and stopped with it. It is
   * no newer item of its chat than the turn that did run, whose words and timing the chat keeps. One that failed before
   * it started (a full queue, a failed preparation) stays the chat's item, so the failure shows.
   */
  const neverRan = async (run: Doc<"runs">) => {
    if (run.status === "running") return false;
    // Every attempt at it, so a retry stopped before it started still counts the attempt that ran.
    const attempts = await ctx.db.query("codexTurns").withIndex("by_run", (q) => q.eq("runId", run._id)).take(20);
    return attempts.length > 0 && attempts.every((turn) => turn.startedAt === undefined && turn.stopped === true);
  };
  const allRunners = () => runners ??= ctx.db.query("runners").collect().then((rows) => new Map(rows.map((row) => [row._id, row])));
  /** Approvals still waiting for the owner, as Needs you lists them. */
  const pending = () => asking ??= ctx.db.query("approvals")
    .withIndex("by_status", (q) => q.eq("status", "pending").gt("createdAt", now - APPROVAL_TTL_MS))
    .collect()
    .then(async (rows) => {
      const valid = await Promise.all(rows.map(row => isPendingForOwner(ctx, row)));
      return rows.filter((_row, index) => valid[index]);
    });
  const latestRun = (conversationId: Id<"conversations"> | undefined) => conversationId
    ? ctx.db.query("runs").withIndex("by_conversation", (q) => q.eq("conversationId", conversationId)).order("desc").first()
    : Promise.resolve(null);

  async function holderOf(run: Doc<"runs">): Promise<BoardHolder> {
    const turn = await turnOf(run._id);
    const machine = turn?.runnerId ? (await allRunners()).get(turn.runnerId)?.name : undefined;
    const engine = run.route?.engine ?? turn?.engine;
    const model = run.model ?? run.route?.model ?? turn?.model ?? turn?.requestedModel;
    return { ...(engine ? { engine } : {}), ...(model ? { model } : {}), ...(machine ? { machine } : {}) };
  }

  /** How a run stands: a turn can wait in line, on the owner, or on a computer that went quiet. */
  async function runState(run: Doc<"runs">): Promise<{ status: BoardStatus; label: string }> {
    if (run.status === "ok") return { status: "done", label: "Done" };
    if (run.status === "rejected") return { status: "failed", label: "Rejected" };
    if (run.status === "error") return run.error === STOPPED ? { status: "done", label: "Stopped" } : { status: "failed", label: "Failed" };
    const turn = await turnOf(run._id);
    if (!turn) {
      const steer = await ctx.db.query("codexSteers").withIndex("by_run", q => q.eq("runId", run._id)).first();
      if (steer?.status === "pending" && steer.conversationId === run.conversationId) return { status: "queued", label: "Queued update" };
    }
    if ((await pending()).some((row) => row.conversationId === run.conversationId)) return { status: "waiting", label: "Needs you" };
    if ((await nativeQuestions()).some(row => row.conversationId === run.conversationId)) return { status: "waiting", label: "Needs you" };
    if (!turn) return now - run.startedAt > ORPHAN_MS ? { status: "failed", label: "Interrupted" } : { status: "working", label: "Starting" };
    if (turn.waiting && (turn.status === "queued" || turn.retrying)) return { status: "blocked", label: "Waiting for reset" };
    if (turn.retrying) return { status: "queued", label: "Retrying" };
    // A turn being prepared is the chat working already ("Working for 3s" in the chat); only one waiting its turn is queued.
    if (turn.status === "queued") return turn.preparing ? { status: "working", label: "Starting" } : { status: "queued", label: "Queued" };
    if (turn.status !== "running") return { status: "blocked", label: turn.finalizedAt === undefined ? "Finishing" : "Not running" };
    if (turn.stopRequested) return { status: "blocked", label: "Stopping" };
    const runner = turn.runnerId ? (await allRunners()).get(turn.runnerId) ?? null : null;
    if (turn.status === "running" && turnHealth(turn, runner, now).unresponsive) return { status: "blocked", label: "Computer not responding" };
    return { status: "working", label: "Working" };
  }

  /** The step a running run is on, in the pet's words, and when its latest step began. */
  async function stepOf(run: Doc<"runs">): Promise<{ label: string; at: number }> {
    // The turn's own steps: a sub-agent's are told on its own row.
    const latest = (await ctx.db.query("runSpans").withIndex("by_run_started", (q) => q.eq("runId", run._id)).order("desc").take(40)).filter((span) => !span.agent).slice(0, 6);
    const at = Math.max(run.startedAt, latest[0]?.startedAt ?? 0);
    const asking = (await pending()).find((row) => row.conversationId === run.conversationId);
    if (asking) return { label: "Waiting for you to approve", at: Math.max(at, asking.createdAt) };
    const question = (await nativeQuestions()).find(row => row.conversationId === run.conversationId);
    if (question) return { label: question.questions[0]?.question ?? "Waiting for your answer", at: Math.max(at, question.createdAt) };
    const span = latest.find((item) => item.kind !== "reasoning" && item.kind !== "plan");
    return { label: span ? describeStep(span, { done: span.status !== "running" }).label : "Thinking", at };
  }

  /** What a finished turn answered, in a line; what it did, when its reply is gone. */
  const replyOf = async (run: Doc<"runs">) => firstLine((await turnOf(run._id))?.response) ?? (run.summary || undefined);

  const projectOf = async (...ids: Array<Id<"conversations"> | undefined>) => {
    for (const id of ids) {
      const found = (await chat(id))?.projectId;
      if (found) return { projectId: found };
    }
    return {};
  };

  async function runThread(run: Doc<"runs">): Promise<BoardThread> {
    const conversation = await chat(run.conversationId);
    const state = await runState(run);
    const live = state.status === "working" || state.status === "waiting";
    const step = live ? await stepOf(run) : undefined;
    const failed = state.status === "failed";
    const reason = failed ? plainReason(run.error) ?? (state.label === "Interrupted" ? "Perry restarted in the middle of this turn." : state.label === "Rejected" ? "The engine turned this request down." : NO_REASON) : undefined;
    return {
      // One item per chat, whichever of its turns is latest: its address stays put as turns come and go.
      id: `chat:${run.conversationId}`,
      kind: "chat",
      title: conversation?.title ?? (conversation?.channel === "telegram" ? "Telegram" : conversation?.channel === "whatsapp" ? "WhatsApp" : "Untitled chat"),
      ask: run.prompt,
      ...state,
      ...(reason ? { fix: { reason, action: "chat" as const } } : {}),
      holder: await holderOf(run),
      startedAt: run.startedAt,
      // A running turn changes as it takes each step, so the row's unread mark follows its steps.
      updatedAt: run.finishedAt ?? step?.at ?? run.startedAt,
      ...(run.finishedAt !== undefined ? { finishedAt: run.finishedAt } : {}),
      now: step ? step.label : reason ?? await replyOf(run),
      ...await projectOf(run.conversationId),
      ...(conversation ? { chatId: conversation._id } : {}),
      href: `/chat/${run.conversationId}`,
    };
  }

  async function taskThread(task: Doc<"tasks">): Promise<BoardThread> {
    let execution: Doc<"codexTurns"> | undefined;
    if (task.status === "running" && task.conversationId) {
      const ordinary = (turn: Doc<"codexTurns">) => turn.finalizedAt === undefined && turn.kind !== "compact" && !turn.flush && !turn.checkpoint;
      execution = (await ctx.db.query("codexTurns").withIndex("by_conversation_status", q => q.eq("conversationId", task.conversationId!).eq("status", "running")).take(2)).find(ordinary);
      if (!execution) execution = (await ctx.db.query("codexTurns").withIndex("by_conversation_status", q => q.eq("conversationId", task.conversationId!).eq("status", "queued")).take(MAX_QUEUED_PER_CHAT)).filter(ordinary).sort(byQueuePosition)[0];
      if (!execution) {
        // Read a bounded queue's worth of recent attempts; an older delivery can still own work behind a newer receipt.
        const delivering = await Promise.all((["done", "error"] as const).map(status => ctx.db.query("codexTurns")
          .withIndex("by_conversation_status", q => q.eq("conversationId", task.conversationId!).eq("status", status)).order("desc").take(MAX_QUEUED_PER_CHAT * (ENGINES.length + 4))));
        execution = delivering.flat().filter(ordinary).sort((a, b) => b._creationTime - a._creationTime)[0];
      }
    }
    const recordedRun = !task.conversationId && task.originRunId ? await ctx.db.get(task.originRunId) : null;
    const boundRun = recordedRun && recordedRun.conversationId === task.origin ? recordedRun : null;
    const run = execution ? await ctx.db.get(execution.runId) : boundRun ?? await latestRun(task.conversationId);
    const sourceChat = !task.conversationId && task.origin ? await chat(task.origin) : null;
    const dependencies = await dependenciesOf(ctx, task);
    const pending = dependencies.filter(dependency => dependency.status !== "done");
    let state: { status: BoardStatus; label: string };
    let line: string | undefined;
    if (task.status === "queued") {
      const waiting = task.waiting && task.waiting.until > now;
      state = pending.length ? { status: "blocked", label: "Waiting on tasks" } : waiting ? { status: "blocked", label: "Waiting for reset" } : { status: "queued", label: "Queued" };
      line = pending.length ? pending.map(item => `${item.title}${item.status === "failed" || item.status === "cancelled" || item.status === "missing" ? ` (${item.status})` : ""}`).join(", ") : waiting ? task.waiting!.why : undefined;
    } else if (task.status === "running") {
      if (!task.conversationId && !boundRun) {
        state = { status: "blocked", label: "Tracked" };
        line = sourceChat ? "A plan from a chat. Nothing is running." : "A saved plan. Nothing is running.";
      } else {
        state = run ? await runState(run) : { status: "blocked", label: "Not running" };
        if (state.status === "done") state = { status: "blocked", label: "Not running" };
        line = state.status === "working" || state.status === "waiting" ? (await stepOf(run!)).label
          : state.status === "failed" ? plainReason(run?.error) ?? "It was interrupted partway."
            : state.label === "Finishing" ? "Finished. Saving the result."
              : state.label === "Not running" ? "Stopped partway. Nothing is running."
                : state.label === "Computer not responding" ? "Its computer stopped responding."
                  : state.label === "Stopping" ? "Stopping. What is done is kept."
                    : state.label === "Waiting for reset" ? execution?.waiting?.why : undefined;
      }
    } else if (task.status === "blocked") {
      state = task.completion ? { status: "review", label: "Ready for review" }
        : task.question && (task.decision?.snoozedUntil ?? 0) > now ? { status: "blocked", label: "Snoozed" }
        : task.question ? { status: "waiting", label: "Needs you" } : { status: "blocked", label: "Blocked" };
      line = task.completion ? task.result : task.question;
    } else if (task.status === "failed") {
      state = { status: "failed", label: "Failed" };
      line = plainReason(task.error) ?? NO_REASON;
    } else {
      state = { status: "done", label: task.status === "cancelled" ? "Cancelled" : "Done" };
      line = task.result;
    }
    const over = task.status === "done" || task.status === "failed" || task.status === "cancelled";
    const holder = run ? await holderOf(run) : task.route ? { engine: task.route.engine, ...(task.route.model ? { model: task.route.model } : {}) } : undefined;
    // An expired approval reads as what Perry wanted to do, from the approval itself, however its question was stored.
    // Only until it is answered: the question after a recheck is an ordinary one.
    const expired = task.expiredApprovalId && !task.approvalRecheck ? await ctx.db.get(task.expiredApprovalId) : null;
    const asked = task.status === "blocked" && task.question ? expired ? { ...askOf(approvalQuestion(expired)), expired: true as const } : needOf(task.question) : undefined;
    // A title in the agent's shorthand gives way to the owner's own ask, or to what an expired approval wanted.
    const jargon = isJargon(task.title);
    // The turn of the owner's chat it came from: the one it was recorded in, else the last one before it was made.
    // Looked for among the chat's last 50 turns, so a long chat costs no more than a short one.
    const origin = !jargon || expired ? null : recordedRun ?? (task.origin ? (await ctx.db.query("runs").withIndex("by_conversation", (q) => q.eq("conversationId", task.origin!))
      .order("desc").take(50)).find((run) => run.startedAt <= task.createdAt) ?? null : null);
    const plainTitle = !jargon ? undefined
      : expired ? `Ask again: ${approvalWhat(expired).replace(/^./, (letter) => letter.toUpperCase())}`
        : task.origin ? ownersWords(origin?.prompt) : ownersWords(task.prompt);
    // Tracked in a chat, a failure is picked up there; a background task can run again.
    const fix = task.status === "failed" ? { reason: plainReason(task.error) ?? NO_REASON, action: task.conversationId ? "retry" as const : "chat" as const } : undefined;
    return {
      id: `task:${task._id}`,
      kind: "task",
      title: plainTitle ?? task.title,
      ...(plainTitle ? { agentTitle: task.title } : {}),
      ask: task.prompt,
      ...state,
      ...(fix ? { fix } : {}),
      ...(asked ? { need: asked } : {}),
      ...(task.status === "blocked" && task.completion ? { reviewVersion: task.completion.version } : {}),
      // Perry's own idea with no goal of the owner's behind it is its upkeep, not the owner's work.
      ...(task.initiative && !task.goalId ? { system: true as const } : {}),
      ...(holder ? { holder } : {}),
      startedAt: task.createdAt,
      ...(state.status === "working" && run ? { runningSince: execution?.startedAt ?? run.startedAt } : {}),
      updatedAt: task.updatedAt,
      ...(over ? { finishedAt: task.updatedAt } : {}),
      now: asked?.question ?? firstLine(line),
      ...(task.status === "blocked" && task.question ? { question: task.question } : {}),
      ...(task.projectId ? { projectId: task.projectId } : await projectOf(task.conversationId, task.origin)),
      ...(dependencies.length ? { dependencies } : {}),
      // Its chat can have been deleted since: the task and its result are then read on the Board.
      ...(task.conversationId && await chat(task.conversationId) ? { chatId: task.conversationId } : {}),
      ...(sourceChat ? { sourceChatId: sourceChat._id } : {}),
      canSteer: Boolean(task.status === "running" && task.turns && execution && (execution.status === "queued" || execution.status === "running") && run?.status === "running" && execution.engine && !execution.stopRequested && !execution.guest && !await pausedAt(ctx)),
      href: boardLink({ channel: "tasks", thread: `task:${task._id}` }),
    };
  }

  async function jobThread(job: Doc<"jobs">): Promise<BoardThread> {
    const run = await latestRun(job.conversationId);
    let state: { status: BoardStatus; label: string };
    let line: string | undefined;
    if (run?.status === "running") {
      state = await runState(run);
      line = state.status === "working" || state.status === "waiting" ? (await stepOf(run)).label : undefined;
    } else if (job.waiting) {
      state = { status: "blocked", label: "Waiting for reset" };
      line = job.waiting.why;
    } else if (job.noEngine && job.enabled) {
      // Perry's own upkeep on a computer with no engine ready yet (jobs.noEngine): nothing failed, it waits.
      state = { status: "queued", label: "Waiting for an engine" };
      line = job.noEngine;
    } else if (job.lastError) {
      state = { status: "failed", label: "Failed" };
      line = plainReason(job.lastError) ?? NO_REASON;
    } else if (!job.enabled) {
      state = { status: "done", label: job.runAt !== undefined && job.lastRunAt ? "Done" : "Paused" };
      line = job.lastResult;
    } else if (job.lastRunAt) {
      state = { status: "done", label: "Done" };
      line = job.lastResult;
    } else {
      state = { status: "queued", label: "Scheduled" };
    }
    if (line?.trim() === QUIET) line = "Nothing new";
    const holder = run ? await holderOf(run) : job.engine ? { engine: job.engine, ...(job.model ? { model: job.model } : {}) } : undefined;
    const startedAt = run?.startedAt ?? job.createdAt;
    const updatedAt = Math.max(job.lastRunAt ?? 0, run?.finishedAt ?? run?.startedAt ?? 0, job.createdAt);
    return {
      id: `job:${job._id}`,
      kind: job.builtin === "heartbeat" ? "heartbeat" : "job",
      title: job.name,
      ask: job.prompt,
      ...state,
      ...(state.status === "failed" ? { fix: { reason: plainReason(job.lastError ?? run?.error) ?? NO_REASON, action: "run" as const } } : {}),
      // Perry's own upkeep: the heartbeat, the daily summary, memory and Brain care.
      ...(job.builtin ? { system: true as const } : {}),
      ...(holder ? { holder } : {}),
      startedAt,
      updatedAt,
      ...(run?.finishedAt !== undefined && run.status !== "running" ? { finishedAt: run.finishedAt } : {}),
      now: firstLine(line),
      ...(job.enabled && !job.trigger && run?.status !== "running" && job.nextRunAt > now ? { nextAt: job.nextRunAt } : {}),
      ...await projectOf(job.conversationId, job.origin),
      ...(job.conversationId ? { chatId: job.conversationId } : {}),
      href: boardLink({ channel: job.builtin === "heartbeat" ? "heartbeat" : "jobs", thread: `job:${job._id}` }),
    };
  }

  function watchThread(monitor: Doc<"monitors">): BoardThread {
    const state: { status: BoardStatus; label: string } = !monitor.active ? { status: "done", label: "Paused" }
      : monitor.failures > 0 ? { status: "failed", label: monitor.failures === 1 ? "Check failed" : `${monitor.failures} checks failed` }
        : { status: "working", label: "Watching" };
    return {
      id: `watch:${monitor._id}`,
      kind: "watch",
      title: monitor.title,
      ask: `Watch ${monitor.url} ${CONDITION[monitor.condition]}${monitor.value ? ` “${monitor.value}”` : ""}.`,
      ...state,
      ...(state.status === "failed" ? { fix: { reason: monitor.failures === 1 ? "The last check of the page failed." : `The last ${monitor.failures} checks of the page failed.`, action: "open" as const } } : {}),
      startedAt: monitor.createdAt,
      updatedAt: Math.max(monitor.lastCheckedAt ?? 0, monitor.firedAt ?? 0, monitor.createdAt),
      now: firstLine(monitor.lastObservation),
      href: boardLink({ channel: "watches", thread: `watch:${monitor._id}` }),
    };
  }

  /** A goal: what the owner is after, with its milestones; always there, like a watch, until done or paused. */
  function goalThread(goal: Doc<"goals">): BoardThread {
    const reached = goal.milestones.filter((milestone) => milestone.done).length;
    const state: { status: BoardStatus; label: string } = goal.status === "active" ? { status: "working", label: "Active" }
      : { status: "done", label: goal.status === "paused" ? "Paused" : "Done" };
    const idleDays = Math.floor((now - goal.updatedAt) / DAY);
    const next = goal.milestones.find((milestone) => !milestone.done)?.title;
    return {
      id: `goal:${goal._id}`,
      kind: "goal",
      title: goal.title,
      ask: goal.description ?? goal.title,
      ...state,
      startedAt: goal.createdAt,
      updatedAt: goal.updatedAt,
      now: goal.milestones.length ? `${reached} of ${goal.milestones.length} milestones` : firstLine(goal.description),
      progress: {
        done: reached, total: goal.milestones.length,
        ...(goal.status === "active" && next ? { next, ...(idleDays >= IDLE_GOAL_DAYS ? { idleDays } : {}) } : {}),
      },
      href: boardLink({ channel: "goals", thread: `goal:${goal._id}` }),
    };
  }

  /** The thread a chat's work belongs to: its task or schedule, else the turn itself. */
  async function threadIdOf(conversationId: Id<"conversations"> | undefined, runId?: Id<"runs">): Promise<string | undefined> {
    const conversation = await chat(conversationId);
    if (conversation?.taskId) return `task:${conversation.taskId}`;
    if (conversation?.jobId) return `job:${conversation.jobId}`;
    if (runId) return `chat:${conversationId}`;
    const run = await latestRun(conversationId);
    return run ? `chat:${conversationId}` : undefined;
  }

  /**
   * A sub-agent a turn started (Claude's Agent or Task tool, Codex's spawned agents): the runner reports each in the
   * turn's trace, and codex.recordAgents keeps it as a chat of its own under the turn's chat, with `providerAgent`.
   */
  /** A sub-agent's latest step, from its parent run's steps tagged with it (runSpans.agent); none from an older engine. */
  async function agentStep(runId: Id<"runs">, agent: string): Promise<{ label: string; at: number } | undefined> {
    let seen = 0;
    for await (const span of ctx.db.query("runSpans").withIndex("by_run_started", (q) => q.eq("runId", runId)).order("desc")) {
      if (++seen > 200) break;
      if (span.agent === agent && span.kind !== "reasoning" && span.kind !== "plan" && span.kind !== "commentary") {
        return { label: describeStep(span, { done: span.status !== "running" }).label, at: span.startedAt };
      }
    }
    return undefined;
  }

  async function agentThread(conversation: Doc<"conversations">, parent: string): Promise<BoardThread> {
    const agent = conversation.providerAgent!;
    const asking = (await pending()).some(item => item.conversationId === conversation._id)
      || (await nativeQuestions()).some(item => item.conversationId === conversation._id);
    const state: { status: BoardStatus; label: string } = asking ? { status: "waiting", label: "Needs you" } : agent.status === "running" ? { status: "working", label: "Running" }
      : agent.status === "failed" ? { status: "failed", label: "Failed" } : agent.status === "cancelled" ? { status: "done", label: "Stopped" } : { status: "done", label: "Done" };
    const machine = conversation.codexRunnerId ? (await allRunners()).get(conversation.codexRunnerId)?.name : undefined;
    const lines = (agent.text ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
    // At work, the step it is on (its own, on its parent's run), when the engine reports its steps.
    const step = agent.status === "running" ? await agentStep(agent.runId, agent.id) : undefined;
    return {
      id: `agent:${conversation._id}`,
      kind: "agent",
      title: conversation.title ?? "Agent",
      ask: agent.prompt ?? conversation.title ?? "",
      ...state,
      holder: { ...(conversation.engine ? { engine: conversation.engine } : {}), ...(conversation.model ? { model: conversation.model } : {}), ...(machine ? { machine } : {}) },
      startedAt: agent.startedAt,
      updatedAt: agent.updatedAt ?? agent.startedAt,
      ...(agent.finishedAt !== undefined ? { finishedAt: agent.finishedAt } : {}),
      // While it works, the step it is on, else the last thing it wrote; failed, its last word (why); done, how its answer starts.
      now: step?.label ?? firstLine(agent.status === "done" || agent.status === "cancelled" ? lines[0] : lines.at(-1)),
      ...(step && step.at > (agent.updatedAt ?? 0) ? { updatedAt: step.at } : {}),
      ...(state.status === "failed" ? { fix: { reason: firstLine(lines.at(-1)) ?? NO_REASON, action: "open" as const } } : {}),
      parent,
      chatId: conversation._id,
      ...(conversation.projectId ? { projectId: conversation.projectId } : {}),
      href: boardLink({ thread: `agent:${conversation._id}` }),
    };
  }

  /** The sub-agents started in a chat (each turn's, a task's or a schedule's), each with the thread it belongs to. */
  async function agentsIn(conversationId: Id<"conversations"> | undefined): Promise<Array<{ conversation: Doc<"conversations">; parent?: string }>> {
    if (!conversationId) return [];
    const children = await ctx.db.query("conversations").withIndex("by_parent", (q) => q.eq("parentConversationId", conversationId)).order("desc").take(AGENTS);
    return Promise.all(children.filter((child) => child.providerAgent).map(async (conversation) => ({
      conversation, parent: await threadIdOf(conversationId, conversation.providerAgent!.runId),
    })));
  }

  return { chat, turnOf, joined, neverRan, allRunners, pending, nativeQuestions, latestRun, holderOf, runState, replyOf, runThread, taskThread, jobThread, watchThread, goalThread, threadIdOf, agentThread, agentsIn };
}

export const get = query({
  args: { key: v.string() },
  handler: async (ctx, args): Promise<BoardView> => {
    assertDashboardKey(args.key);
    const now = Date.now();
    const load = loader(ctx, now);
    const threads: BoardThread[] = [];
    const events: BoardEvent[] = [];
    const runners = await load.allRunners();
    const machineOf = async (run: Doc<"runs">) => {
      const turn = await load.turnOf(run._id);
      return turn?.runnerId ? runners.get(turn.runnerId)?.name : undefined;
    };

    // Background tasks: every one going, then the latest that are over.
    const active = (await Promise.all((["blocked", "running", "queued"] as const).map((status) =>
      ctx.db.query("tasks").withIndex("by_status", (q) => q.eq("status", status)).collect()))).flat();
    const seen = new Set(active.map((task) => task._id));
    const ended = (await ctx.db.query("tasks").withIndex("by_updated").order("desc").take(ENDED_TASKS + active.length))
      .filter((task) => !seen.has(task._id)).slice(0, ENDED_TASKS);
    // The line queued tasks wait in, oldest first, as tasks.tick starts them; one waiting for a reset is out of it.
    const ready = await Promise.all(active.filter(task => task.status === "queued" && !(task.waiting && task.waiting.until > now))
      .map(async task => (await dependenciesOf(ctx, task)).every(item => item.status === "done") ? task : null));
    const line = ready.filter((task): task is Doc<"tasks"> => task !== null).sort((a, b) => a.createdAt - b.createdAt).map(task => task._id);
    for (const task of [...active, ...ended]) {
      const thread = await load.taskThread(task);
      if (line.includes(task._id)) thread.inLine = line.indexOf(task._id) + 1;
      threads.push(thread);
      events.push({ id: `${thread.id}:queued`, thread: thread.id, at: task.createdAt, verb: "queued", status: "queued", text: task.title });
      if (task.status === "blocked" && task.question) events.push({ id: `${thread.id}:asked:${task.updatedAt}`, thread: thread.id, at: task.updatedAt, verb: "asked", status: "waiting", text: task.question });
      if (task.status === "done") events.push({ id: `${thread.id}:done`, thread: thread.id, at: task.updatedAt, verb: "finished", status: "done", text: firstLine(task.result) ?? task.title });
      if (task.status === "failed") events.push({ id: `${thread.id}:failed`, thread: thread.id, at: task.updatedAt, verb: "failed", status: "failed", text: firstLine(task.error) ?? task.title });
      if (task.status === "cancelled") events.push({ id: `${thread.id}:stopped`, thread: thread.id, at: task.updatedAt, verb: "stopped", status: "done", text: task.title });
    }

    for (const job of await ctx.db.query("jobs").collect()) threads.push(await load.jobThread(job));
    // A goal the owner set aside is off the board; it is kept, and comes back when they bring it back.
    for (const goal of await ctx.db.query("goals").collect()) if (!goal.archivedAt) threads.push(load.goalThread(goal));
    for (const monitor of await ctx.db.query("monitors").collect()) {
      const thread = load.watchThread(monitor);
      threads.push(thread);
      if (monitor.firedAt) events.push({ id: `${thread.id}:fired:${monitor.firedAt}`, thread: thread.id, at: monitor.firedAt, verb: "fired", text: firedOn(monitor) ? firstLine(monitor.lastObservation) : undefined });
    }

    // Turns: a chat's own are threads of their own; a task's or a schedule's go on its thread. The latest, and
    // whatever is still going however long ago it began: each computer's queued and running turns, and the turn of
    // a chat waiting on an approval.
    const runs = await ctx.db.query("runs").withIndex("by_started").order("desc").take(RUNS);
    const have = new Set(runs.map((run) => run._id));
    const keep = (run: Doc<"runs"> | null) => { if (run && !have.has(run._id)) { have.add(run._id); runs.push(run); } };
    for (const runnerId of runners.keys()) {
      for (const status of ["running", "queued"] as const) {
        for (const turn of await ctx.db.query("codexTurns").withIndex("by_runner_status", (q) => q.eq("runnerId", runnerId).eq("status", status)).take(50)) keep(await ctx.db.get(turn.runId));
      }
    }
    for (const approval of await load.pending()) keep(await load.latestRun(approval.conversationId));
    // A chat is listed once, as its latest turn; a turn still going wins over a newer one queued behind it.
    const latestOf = new Map<Id<"conversations">, Doc<"runs">>();
    // A run that ended before it started, kept only for a chat with no run that did start.
    const unstarted = new Map<Id<"conversations">, Doc<"runs">>();
    for (const run of runs) {
      // A message that joined a running reply is part of that reply, not the chat's latest turn.
      if (await load.joined(run._id)) continue;
      if (await load.neverRan(run)) {
        const kept = unstarted.get(run.conversationId);
        if (!kept || run.startedAt > kept.startedAt) unstarted.set(run.conversationId, run);
        continue;
      }
      const held = latestOf.get(run.conversationId);
      // Two running turns: the older is the one at work and the newer waits behind it, as the chat view opens it.
      const running = run.status === "running";
      if (!held || (running !== (held.status === "running") ? running : running ? run.startedAt < held.startedAt : run.startedAt > held.startedAt)) latestOf.set(run.conversationId, run);
    }
    for (const [conversationId, run] of unstarted) if (!latestOf.has(conversationId)) latestOf.set(conversationId, run);
    for (const run of runs) {
      const conversation = await load.chat(run.conversationId);
      const chatRun = !conversation?.taskId && !conversation?.jobId;
      // A deleted chat's turns are gone from the board with it, and a settled chat leaves it until something new happens there.
      const own = chatRun && Boolean(conversation) && !conversation?.providerAgent && !isSettled(conversation!);
      const thread = own && latestOf.get(run.conversationId) === run ? await load.runThread(run) : null;
      if (thread) threads.push(thread);
      const id = conversation?.providerAgent ? `agent:${conversation._id}` : thread?.id ?? await load.threadIdOf(run.conversationId, run._id);
      const machine = await machineOf(run);
      events.push({ id: `run:${run._id}:started`, thread: id, at: run.startedAt, verb: "started", text: chatRun ? firstLine(run.prompt, 120) : undefined, ...(machine ? { machine } : {}) });
      if (run.status === "running") {
        const said = await ctx.db.query("runSpans").withIndex("by_run_started", (q) => q.eq("runId", run._id)).order("desc")
          .filter((q) => q.eq(q.field("kind"), "commentary")).first();
        const text = firstLine(said?.output ? citedMemories(said.output).text : undefined);
        if (said && text) events.push({ id: `span:${said._id}`, thread: id, at: said.startedAt, verb: "posted", status: "working", text, ...(machine ? { machine } : {}) });
      } else if (run.finishedAt !== undefined && !conversation?.taskId) {
        // A task says how it ended once, from the task; each turn of a chat or run of a schedule says it here.
        const state = await load.runState(run);
        const verb: BoardVerb = state.label === "Stopped" ? "stopped" : state.status === "failed" ? "failed" : "finished";
        events.push({ id: `run:${run._id}:${verb}`, thread: id, at: run.finishedAt, verb, status: verb === "failed" ? "failed" : "done", text: verb === "failed" ? firstLine(run.error) : verb === "finished" && chatRun ? await load.replyOf(run) : undefined, ...(machine ? { machine } : {}) });
      }
    }

    const waiting: BoardWaiting[] = [];
    for (const question of await load.nativeQuestions()) {
      const chat = await load.chat(question.conversationId);
      const thread = chat?.providerAgent ? `agent:${chat._id}` : await load.threadIdOf(question.conversationId);
      const text = question.questions.map(item => item.question).join("\n");
      waiting.push({ id: `native-question:${question._id}`, kind: "question", text, need: needOf(text), where: chat?.title, ...(thread ? { thread } : {}), href: `/chat/${question.conversationId}`, at: question.createdAt });
    }
    const byId = new Map(threads.map((thread) => [thread.id, thread]));
    for (const task of active) {
      if (isAsking(task, now)) {
        const thread = byId.get(`task:${task._id}`);
        waiting.push({
          id: `question:${task._id}`, kind: "question", text: task.question!, need: thread?.need ?? needOf(task.question!), where: thread?.title ?? task.title, thread: `task:${task._id}`,
          href: boardLink({ channel: "tasks", thread: `task:${task._id}` }), at: task.updatedAt, ...(task.decision ? { also: [{ id: task._id, version: task.decision.version }] } : {}),
        });
      }
    }
    for (const approval of await load.pending()) {
      const chat = await load.chat(approval.conversationId);
      const thread = chat?.providerAgent ? `agent:${chat._id}` : await load.threadIdOf(approval.conversationId);
      const details = `${approval.title}${approval.detail?.trim() ? `\n\n${approval.detail.trim()}` : ""}`;
      waiting.push({
        id: `approval:${approval._id}`, kind: "approval", text: approval.title, need: { question: approval.followUp ? approval.title : `Perry wants to ${approvalWhat(approval)}. Allow it?`, details, yesNo: true },
        ...(chat?.title ? { where: chat.title } : {}), ...(thread ? { thread } : {}),
        href: boardLink({ thread: thread ?? `approval:${approval._id}` }), at: approval.createdAt, ...(approval.kind === "command" ? { command: true } : {}),
      });
      events.push({ id: `approval:${approval._id}`, ...(thread ? { thread } : {}), at: approval.createdAt, verb: "approval", status: "waiting", text: approval.title, href: boardLink({ thread: thread ?? `approval:${approval._id}` }) });
    }

    // Sub-agents, under the thread whose turn started them; their starts and ends are told on that thread.
    const parents = new Set(threads.map((thread) => thread.id));
    const chats = new Set(threads.flatMap((thread) => thread.chatId ? [thread.chatId] : []));
    for (const chatId of chats) {
      for (const { conversation, parent } of await load.agentsIn(chatId)) {
        if (!parent || !parents.has(parent)) continue;
        const agent = await load.agentThread(conversation, parent);
        threads.push(agent);
        const tag = { id: agent.id, title: agent.title };
        const machine = agent.holder?.machine;
        events.push({ id: `${agent.id}:started`, thread: parent, at: agent.startedAt, verb: "started", status: "working", agent: tag, ...(machine ? { machine } : {}) });
        if (agent.finishedAt !== undefined) {
          const verb: BoardVerb = agent.status === "failed" ? "failed" : agent.label === "Stopped" ? "stopped" : "finished";
          events.push({ id: `${agent.id}:${verb}`, thread: parent, at: agent.finishedAt, verb, status: agent.status, agent: tag, ...(agent.now ? { text: agent.now } : {}), ...(machine ? { machine } : {}) });
        }
      }
    }

    // The same question asked again (the same request whose approval expired twice) is one item: the newest, with how
    // many, answering the others with it. The older copies leave the board.
    const asked = new Map<string, BoardWaiting>();
    const copies = new Set<string>();
    for (const item of [...waiting].sort((a, b) => b.at - a.at)) {
      const key = `${item.kind}\u0000${item.where ?? ""}\u0000${item.need.question}\u0000${item.need.details ?? ""}`;
      const kept = asked.get(key);
      if (!kept) { asked.set(key, item); continue; }
      // Only an expired approval asked again has copies to answer with it; two tasks or chats asking alike are two items.
      if (!item.also || !kept.also || !item.need.expired || !kept.need.expired) continue;
      kept.count = (kept.count ?? 1) + 1;
      kept.also.push(...item.also);
      copies.add(item.id);
      if (item.thread) copies.add(item.thread);
    }
    if (copies.size) {
      waiting.splice(0, waiting.length, ...waiting.filter((item) => !copies.has(item.id)));
      threads.splice(0, threads.length, ...threads.filter((thread) => !copies.has(thread.id) && !(thread.parent && copies.has(thread.parent))));
    }

    const rank: Record<BoardStatus, number> = { waiting: 0, working: 1, review: 2, blocked: 3, queued: 4, failed: 5, done: 5 };
    // An event of a thread no longer on the board (an older task's turn) is left off the rail; an approval from a
    // chat whose turn is not on it stays, and opens where it is answered.
    const listed = new Set(threads.map((thread) => thread.id));
    const placed = events.flatMap((event) => !event.thread || listed.has(event.thread) ? [event]
      : event.verb === "approval" ? [(({ thread: _thread, ...rest }) => rest)(event)] : []);
    const weeklyReviews = await ctx.db.query("autopilotRuns").withIndex("by_executor_state", q =>
      q.eq("executor", handle()?.device() ?? "").eq("state", "review")).take(20);
    return {
      weeklyReviews: weeklyReviews.filter(row => row.deadline && row.deadline > now).length,
      threads: threads.sort((a, b) => rank[a.status] - rank[b.status] || b.updatedAt - a.updatedAt),
      // Each thread's latest event, before the cut: a busy schedule's many runs never crowd the others out.
      events: latestEach(placed).slice(0, EVENTS),
      waiting: waiting.map((item) => item.thread && !listed.has(item.thread) ? (({ thread: _thread, ...rest }) => rest)(item) : item).sort((a, b) => b.at - a.at),
      projects: (await ctx.db.query("projects").collect()).map((project) => ({ id: project._id, name: project.name })).sort((a, b) => a.name.localeCompare(b.name)),
      machines: [...runners.values()].filter((runner) => !runner.revoked).map((runner) => ({ name: runner.name, online: now - (runner.lastSeenAt ?? 0) < ONLINE_MS })),
    };
  },
});

/** One thread, with the feed of what it did: its turns and their steps, what it said, asked and ended with. */
export const thread = query({
  args: { key: v.string(), id: v.string() },
  handler: async (ctx, args): Promise<ThreadView | null> => {
    assertDashboardKey(args.key);
    const now = Date.now();
    const load = loader(ctx, now);
    const [kind, raw] = [args.id.slice(0, args.id.indexOf(":")), args.id.slice(args.id.indexOf(":") + 1)];
    const feed: FeedItem[] = [];

    /** The last step a run took, in its words ("Ran bank-cli export"), for a failure to say where it stopped. */
    const lastStep = async (run: Doc<"runs"> | null | undefined) => {
      if (!run) return {};
      for await (const span of ctx.db.query("runSpans").withIndex("by_run_started", (q) => q.eq("runId", run._id)).order("desc")) {
        if (!span.agent && span.kind !== "reasoning" && span.kind !== "plan" && span.kind !== "commentary") return { step: describeStep(span, { done: true }).label };
      }
      return {};
    };
    const runFeed = async (run: Doc<"runs">, withEnd: boolean) => {
      const state = await load.runState(run);
      // What Perry told itself (a worker's report, a memory checkpoint), or a contact wrote, is no message of the owner's. A run whose turn is gone is told by its words.
      const turn = kind === "chat" || kind === "run" ? await load.turnOf(run._id) : undefined;
      const own = turn ? !turn.hidden && !turn.checkpoint && !turn.flush && !turn.guest : !SYSTEM_PROMPT.test(run.prompt);
      const ask = (kind === "chat" || kind === "run") && own ? withoutNotes(run.prompt).trim() : "";
      feed.push({ kind: "run", id: `run:${run._id}`, runId: run._id, at: run.startedAt, holder: await load.holderOf(run), ...state, ...(ask ? { ask } : {}), ...(run.route ? { route: run.route } : {}), ...(run.finishedAt !== undefined ? { endedAt: run.finishedAt } : {}) });
      // A turn's reply is the last of its timeline; only a failure needs saying after it.
      if (withEnd && run.finishedAt !== undefined && run.status === "error" && run.error !== STOPPED) {
        feed.push({ kind: "error", id: `run:${run._id}:error`, at: run.finishedAt, text: run.error ?? "It stopped without saying why.", ...await lastStep(run) });
      }
    };
    const approvalsIn = async (conversationId: Id<"conversations"> | undefined) => {
      if (!conversationId) return;
      for (const row of (await load.nativeQuestions()).filter(row => row.conversationId === conversationId)) feed.push({ kind: "question", id: `native-question:${row._id}`, at: row.createdAt, text: row.questions.map(item => item.question).join("\n"), href: `/chat/${conversationId}` });
      for (const row of (await load.pending()).filter((item) => item.conversationId === conversationId)) {
        feed.push({ kind: "approval", id: `approval:${row._id}`, at: row.createdAt, text: row.title, href: `/chat/${conversationId}` });
      }
    };
    const runsOf = async (conversationId: Id<"conversations"> | undefined, count: number) => conversationId
      ? (await ctx.db.query("runs").withIndex("by_conversation", (q) => q.eq("conversationId", conversationId)).order("desc").take(count)).reverse()
      : [];
    /** Other tasks whose same approval expired too, matched as the Board merges them. */
    const copiesOf = async (task: Doc<"tasks">, thread: BoardThread) => {
      const copies: NonNullable<ThreadView["copies"]> = [];
      for (const other of await ctx.db.query("tasks").withIndex("by_status", (q) => q.eq("status", "blocked")).collect()) {
        if (other._id === task._id || !other.expiredApprovalId || other.approvalRecheck || !other.decision || !isAsking(other, now)) continue;
        const { title, need } = await load.taskThread(other);
        if (need?.expired && title === thread.title && need.question === thread.need?.question && need.details === thread.need.details) copies.push({ id: other._id, version: other.decision.version });
      }
      return copies;
    };
    /** The sub-agents a thread's turns started, for its pane to list. */
    const agentsOf = async (thread: BoardThread) => thread.chatId
      ? (await Promise.all((await load.agentsIn(thread.chatId)).filter((item) => item.parent === thread.id).map((item) => load.agentThread(item.conversation, thread.id))))
        .sort((a, b) => a.startedAt - b.startedAt)
      : [];
    const withAgents = async (view: ThreadView): Promise<ThreadView> => {
      const agents = await agentsOf(view.thread);
      return agents.length ? { ...view, agents } : view;
    };
    const sorted = (thread: BoardThread, plan?: Doc<"tasks">["plan"]): ThreadView => ({
      thread,
      ...(plan?.length ? { plan } : {}),
      // Oldest first, as a thread reads: a turn's line before its steps, what it ended with after them.
      feed: feed.sort((a, b) => a.at - b.at || PLACE[a.kind] - PLACE[b.kind]),
    });

    if (kind === "task") {
      const id = ctx.db.normalizeId("tasks", raw);
      const task = id ? await ctx.db.get(id) : null;
      if (!task) return null;
      const boundRun = !task.conversationId && task.originRunId ? await ctx.db.get(task.originRunId) : null;
      const runs = boundRun && boundRun.conversationId === task.origin ? [boundRun] : await runsOf(task.conversationId, TASK_RUNS);
      for (const run of runs) await runFeed(run, false);
      for (const said of task.steering ?? []) feed.push({ kind: "said", id: `said:${said.requestId}`, at: said.createdAt, text: said.text });
      await approvalsIn(task.conversationId ?? (boundRun && boundRun.conversationId === task.origin ? task.origin : undefined));
      if (task.status === "blocked" && task.question) feed.push({ kind: "question", id: `${args.id}:question`, at: task.updatedAt, text: task.question, href: boardLink({ channel: "tasks", thread: `task:${task._id}` }) });
      if ((task.status === "done" || task.completion) && task.result) feed.push({ kind: "result", id: `${args.id}:result`, at: task.completion?.createdAt ?? task.updatedAt, text: task.result });
      if (task.status === "failed") feed.push({ kind: "error", id: `${args.id}:error`, at: task.updatedAt, text: task.error ?? "It stopped without saying why.", ...await lastStep(runs.at(-1)) });
      const thread = await load.taskThread(task);
      return withAgents({ ...sorted(thread, task.plan), task, ...(thread.need?.expired && isAsking(task, now) ? { copies: await copiesOf(task, thread) } : {}) });
    }
    if (kind === "job") {
      const id = ctx.db.normalizeId("jobs", raw);
      const job = id ? await ctx.db.get(id) : null;
      if (!job) return null;
      const runs = await runsOf(job.conversationId, JOB_RUNS);
      for (const run of runs) await runFeed(run, run !== runs.at(-1));
      await approvalsIn(job.conversationId);
      const last = runs.at(-1);
      const endedAt = last?.finishedAt ?? job.lastRunAt;
      if (last?.status !== "running" && endedAt !== undefined) {
        if (job.lastError) feed.push({ kind: "error", id: `${args.id}:error`, at: endedAt, text: job.lastError, ...await lastStep(last) });
        else if (job.lastResult) {
          feed.push({ kind: "result", id: `${args.id}:result`, at: endedAt, text: job.lastResult.trim() === QUIET ? "Nothing new." : job.lastResult });
          const item = feed.find((entry) => entry.kind === "run" && entry.runId === last?._id);
          if (item?.kind === "run") item.omit = job.lastResult;
        }
      }
      return withAgents(sorted(await load.jobThread(job)));
    }
    if (kind === "chat") {
      // A chat, as the board lists it: its latest turns, oldest first, ending in the latest reply.
      const id = ctx.db.normalizeId("conversations", raw);
      const conversation = id ? await ctx.db.get(id) : null;
      if (!conversation || conversation.taskId || conversation.jobId || conversation.providerAgent) return null;
      // Messages that joined a running reply are part of it, not turns of their own.
      const all = await runsOf(conversation._id, TASK_RUNS);
      const joinedTo = await Promise.all(all.map((run) => load.joined(run._id)));
      const runs = all.filter((_, index) => !joinedTo[index]);
      // As the board lists it: a turn still going, else the last that started, else the last of all.
      const unstarted = await Promise.all(runs.map((run) => load.neverRan(run)));
      const latest = runs.find((run) => run.status === "running") ?? runs.filter((_, index) => !unstarted[index]).at(-1) ?? runs.at(-1);
      if (!latest) return null;
      for (const run of runs) await runFeed(run, true);
      if (latest.status === "running") await approvalsIn(conversation._id);
      const reply = latest.status === "ok" ? (await load.turnOf(latest._id))?.response?.trim() : undefined;
      if (reply && latest.finishedAt !== undefined) {
        feed.push({ kind: "result", id: `run:${latest._id}:reply`, at: latest.finishedAt, text: reply, reply: true });
        const item = feed.find((entry) => entry.kind === "run" && entry.runId === latest._id);
        if (item?.kind === "run") item.omit = reply;
      }
      return withAgents(sorted(await load.runThread(latest)));
    }
    if (kind === "run") {
      const id = ctx.db.normalizeId("runs", raw);
      const run = id ? await ctx.db.get(id) : null;
      if (!run) return null;
      await runFeed(run, true);
      if (run.status === "running") await approvalsIn(run.conversationId);
      // A chat turn ends in its reply, which the turn keeps whether or not one of its steps carried it.
      const reply = run.status === "ok" ? (await load.turnOf(run._id))?.response?.trim() : undefined;
      if (reply && run.finishedAt !== undefined) {
        feed.push({ kind: "result", id: `run:${run._id}:reply`, at: run.finishedAt, text: reply, reply: true });
        const item = feed.find((entry) => entry.kind === "run");
        if (item?.kind === "run") item.omit = reply;
      }
      return withAgents(sorted(await load.runThread(run)));
    }
    if (kind === "watch") {
      const id = ctx.db.normalizeId("monitors", raw);
      const monitor = id ? await ctx.db.get(id) : null;
      if (!monitor) return null;
      if (monitor.firedAt) feed.push({ kind: "result", id: `${args.id}:fired`, at: monitor.firedAt, text: firedOn(monitor) && monitor.lastObservation ? monitor.lastObservation : "Its condition was met." });
      if (monitor.lastCheckedAt && monitor.lastObservation && !firedOn(monitor)) feed.push({ kind: "update", id: `${args.id}:checked`, at: monitor.lastCheckedAt, text: monitor.lastObservation });
      if (monitor.failures > 0 && monitor.lastCheckedAt) feed.push({ kind: "error", id: `${args.id}:failing`, at: monitor.lastCheckedAt, text: monitor.failures === 1 ? "The last check failed." : `The last ${monitor.failures} checks failed.` });
      return sorted(load.watchThread(monitor));
    }
    if (kind === "agent") {
      const id = ctx.db.normalizeId("conversations", raw);
      const conversation = id ? await ctx.db.get(id) : null;
      if (!conversation?.providerAgent || !conversation.parentConversationId) return null;
      const parentId = await load.threadIdOf(conversation.parentConversationId, conversation.providerAgent.runId);
      if (!parentId) return null;
      const agent = await load.agentThread(conversation, parentId);
      await approvalsIn(conversation._id);
      const [parentKind, parentRaw] = [parentId.slice(0, parentId.indexOf(":")), parentId.slice(parentId.indexOf(":") + 1)];
      // A chat parent is listed as the chat's latest turn, as the board lists the chat itself.
      const parentDoc = parentKind === "task" ? await ctx.db.get(parentRaw as Id<"tasks">) : parentKind === "job" ? await ctx.db.get(parentRaw as Id<"jobs">)
        : parentKind === "chat" ? await load.latestRun(parentRaw as Id<"conversations">) : await ctx.db.get(parentRaw as Id<"runs">);
      const parentThread = !parentDoc ? undefined : parentKind === "task" ? await load.taskThread(parentDoc as Doc<"tasks">)
        : parentKind === "job" ? await load.jobThread(parentDoc as Doc<"jobs">) : await load.runThread(parentDoc as Doc<"runs">);
      const text = conversation.providerAgent.text?.trim();
      if (agent.status === "failed") feed.push({ kind: "error", id: `${args.id}:error`, at: agent.finishedAt ?? agent.updatedAt, text: text ? firstLine(text.split("\n").filter(Boolean).at(-1)) ?? text : "It stopped without saying why." });
      return {
        ...sorted(agent),
        parent: { id: parentId, title: parentThread?.title ?? "its turn", chatId: conversation.parentConversationId, ...(parentThread?.holder ? { holder: parentThread.holder } : {}) },
        ...(text ? { output: text } : {}),
        steps: { runId: conversation.providerAgent.runId, agent: conversation.providerAgent.id },
      };
    }
    if (kind === "goal") {
      const id = ctx.db.normalizeId("goals", raw);
      const goal = id ? await ctx.db.get(id) : null;
      if (!goal) return null;
      return sorted(load.goalThread(goal), goal.milestones.map((milestone) => ({ title: milestone.title, status: milestone.done ? "done" as const : "pending" as const })));
    }
    return null;
  },
});
