import { liveSpeech } from "./screen";
import { deliverTurnInOrder } from "./lib/turn-delivery";
import { settleAfterTurn } from "./settle";
import { writingInstructions } from "./assistant";
import { preferences } from "./writing";
import { mainDevice, thisDevice } from "./lib/sync";
import { queueProgress, queueText } from "./whatsapp";
import { createHash, randomBytes } from "node:crypto";
import { ArgumentError } from "../server/validate";
import { ACK, DONE, REACTION_ONLY } from "./reactions";
import { discardPending } from "./phoneInbox";
import { deleteStream, snapshotStream, streamBody, streamState } from "./lib/turn-stream";
import { lineOf, touchActivity } from "./liveActivity";
import { turnErrorCode, turnErrorDetail, turnErrorText } from "../lib/turn-errors";
import { ConvexError, v, type Infer } from "convex/values";
import { markUsed } from "./archive";
import { TAKE_LONGER_MAX_MIN } from "./lib/turnLimits";
import { readPlan } from "./lib/approvalLearning";
import { settleRunSpans } from "./lib/settle-traces";
import { completionResult, settleHandoffs, settleTrackedTasks } from "./tasks";
import { internalAction, internalMutation, internalQuery, mutation, query, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { api, internal } from "./_generated/api";
import { createThread, saveMessages, handoffText, historyOf } from "./lib/agent";
import { CAPTION_LIMIT, UPLOAD_LIMIT, deleteMessage, editDraft, finishDraft, sendDraft, sendFile, sendMessage } from "./lib/telegram";
import { COMPACTED, runLabel, type Access } from "./lib/commands";
import { ENGINE_LABELS, ENGINES, NO_ENGINE, refusal, type EngineKind } from "./lib/engines";
import { engineFor } from "./installation";
import { assertRunning, pausedAt } from "./pause";
import { authenticate } from "./runner";
import { recordTurnHeartbeat } from "./lib/turn-health";
import { ABSOLUTE_PATH, describePath, stepsKey } from "./media";
import { index as indexInLibrary, isLocalAttachment, localRunnerId } from "./library";
import { isHeartbeat, QUIET } from "./jobs";
import { HIDDEN, hide, savedValues } from "./vault";
import { takeFromOutbox } from "./conversations";
import { assertQueueRoom, byQueuePosition, queuePosition, steerable, waitingCount, MAX_QUEUED_PER_CHAT, QUEUE_FULL } from "./queue";
import { isDesktopTool, summarize } from "./lib/activity";
import { HANDOFF_INSTRUCTIONS, handoffHistory, moveChat, resetWaitFor, retryable } from "./routing";
import { FORGET_SESSION, engineLockable, engineReady, engineUsable, isOnline, recordEngines, resumeOf, statusesOf, tooOld } from "./engines";
import { vAccess, vCodexModel, vEngine, vGuestMessage, vRoute, vSpanKind, vSpanStatus, vTurnAttachment, vUsage, vTurnErrorCode, vFileDelivery } from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { isInteractiveInput } from "../lib/interactive";
import { HANDOFF_WORDS_HELD, HELD_FOR_OWNER } from "./lib/provenance";
import { citedMemories } from "../lib/reply-text";
import { withoutVisuals } from "../lib/visual";
import { keptDigest } from "./lib/told";

const ATTACHMENTS_MARKER = /\s*<!-- attachments:[^>]+ -->\s*$/;

// --- For runners from before engines ------------------------------------------
// A computer connected with `pnpm run connect` may run an older runner than
// this server. These are the calls it makes, kept working on engines.ts.

/** Codex's account, as a runner from before engines reports it. */
export const reportAccount = mutation({
  args: {
    token: v.string(),
    available: v.boolean(),
    authMode: v.optional(v.string()),
    planType: v.optional(v.string()),
    error: v.optional(v.string()),
    models: v.optional(v.array(vCodexModel)),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const others = statusesOf(runner).filter((status) => status.kind !== "codex").map(({ updatedAt: _updatedAt, ...status }) => status);
    await recordEngines(ctx, runner, [...others, {
      kind: "codex",
      installed: args.available,
      signedIn: args.authMode === "chatgpt",
      auth: { type: args.authMode, label: args.authMode === "chatgpt" ? "ChatGPT" : args.authMode, plan: args.planType },
      models: args.models ?? [],
      error: args.error,
    }]);
    return null;
  },
});

export const queuedAuth = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const request = runner.engineAuth?.codex;
    return request?.status === "queued" ? { id: request.id, kind: request.kind } : null;
  },
});

export const recoverAuth = mutation({
  args: { token: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.runMutation(api.engines.recoverAuth, args);
    return null;
  },
});

export const claimAuth = mutation({
  args: { token: v.string(), id: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => await ctx.runMutation(api.engines.claimAuth, { ...args, engine: "codex" }),
});

export const updateAuth = mutation({
  args: {
    token: v.string(),
    id: v.number(),
    status: v.union(v.literal("running"), v.literal("done"), v.literal("error")),
    verificationUrl: v.optional(v.string()),
    userCode: v.optional(v.string()),
    error: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { verificationUrl, userCode, ...args }) => {
    await ctx.runMutation(api.engines.updateAuth, {
      ...args,
      engine: "codex",
      ...(verificationUrl && userCode ? { interaction: { type: "deviceCode" as const, verificationUrl, userCode } } : {}),
    });
    return null;
  },
});

/** An engine's word that the session a turn resumed is not there (Claude Code's, for one): see finishTurn. */
const SESSION_GONE = /No conversation found with session ID/i;

/**
 * The chat's runner, or the freshest online one for a chat that has none yet,
 * with the chat's engine signed in. A chat stays on its computer, but that
 * computer connected again under a new token (runner.json rewritten, so the
 * server paired it afresh) is still it: the chat moves to the new runner,
 * since its engine sessions are on that disk. A chat with someone else goes
 * only to a runner that can lock its engine down for it. A built-in job's chat
 * is Perry's own upkeep, which needs no one computer: when its computer is
 * offline, revoked or gone, or can't run the engine now, it moves to an online
 * computer that can, main first, and starts a new session there with the chat
 * so far, rather than fail until its computer comes back. A job the owner or
 * Perry made stays, since it may need that computer's files, apps or browser:
 * offline, it fails and says so. Removing the computer lets its chat go, except
 * a folder job's, which never moves (runner.revokeRunner).
 */
export async function pickRunner(ctx: MutationCtx, conversation: Doc<"conversations">, engine: EngineKind): Promise<Id<"runners"> | null> {
  let project = conversation.projectId ? await ctx.db.get(conversation.projectId) : null;
  // A task asked to run on one computer runs there (queue_task's computer). Its project's chats moved to another
  // computer since: the task's chat leaves the project rather than follow them.
  const task = conversation.taskId ? await ctx.db.get(conversation.taskId) : null;
  if (task?.runnerId) {
    if (project && (project.workspace?.runnerId ?? project.runnerId ?? task.runnerId) !== task.runnerId) {
      await ctx.db.patch(conversation._id, { projectId: undefined });
      project = null;
    }
    if (!project) {
      const runner = await ctx.db.get(task.runnerId);
      if (!runner || !isOnline(runner) || !engineUsable(runner, engine)) return null;
      if (conversation.codexRunnerId !== runner._id) await ctx.db.patch(conversation._id, { codexRunnerId: runner._id, resume: undefined, codexThreadId: undefined });
      return runner._id;
    }
  }
  const projectRunner = project?.workspace?.runnerId ?? project?.runnerId;
  if (projectRunner) {
    const runner = await ctx.db.get(projectRunner);
    if (!runner || !isOnline(runner) || !engineUsable(runner, engine)) return null;
    if (conversation.codexRunnerId !== runner._id) await ctx.db.patch(conversation._id, { codexRunnerId: runner._id, resume: undefined, codexThreadId: undefined });
    return runner._id;
  }
  const pinned = conversation.codexRunnerId ? await ctx.db.get(conversation.codexRunnerId) : null;
  const job = conversation.jobId ? await ctx.db.get(conversation.jobId) : null;
  const locked = conversation.contactId || isHeartbeat(job) || job?.routine;
  const online = (item: Doc<"runners">) => isOnline(item) && engineUsable(item, engine) && (!locked || engineLockable(item, engine));
  if (pinned && online(pinned)) { if (project) await ctx.db.patch(project._id, { runnerId: pinned._id }); return pinned._id; }
  const sameComputer = (item: Doc<"runners">) => !!pinned?.hostname && item.hostname === pinned.hostname && item.platform === pinned.platform;
  const roams = Boolean(job?.builtin) && !project;
  // Synced, a new chat starts on the computer it was started from (failure-cases.md, 32); a built-in job's on the main one.
  const here = (roams ? mainDevice() : undefined) ?? thisDevice();
  const runner = (await ctx.db.query("runners").order("desc").take(20))
    .filter((item) => online(item) && (!conversation.codexRunnerId || roams || sameComputer(item)))
    .sort((a, b) => Number(sameComputer(b)) - Number(sameComputer(a))
      || Number(Boolean(here) && b.device === here) - Number(Boolean(here) && a.device === here) || (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0))[0];
  if (!runner) return null;
  // Another computer: its engine sessions are on the old one's disk, so it starts one here, seeded with the chat.
  const moved = Boolean(conversation.codexRunnerId) && !sameComputer(runner);
  await ctx.db.patch(conversation._id, {
    codexRunnerId: runner._id,
    ...(moved ? { ...FORGET_SESSION, recallDigest: undefined, projectDigest: undefined, contextFill: undefined, contextWindow: undefined } : {}),
  });
  if (project) await ctx.db.patch(project._id, { runnerId: runner._id });
  return runner._id;
}

/**
 * A built-in job's chat, on the computer its next turn runs on: moved before the turn is prepared (brain.ts), so
 * what goes with it (About me, what is pinned) is for the new session, not what the old one had yet to see.
 */
export const placeJobChat = internalMutation({
  args: { id: v.id("conversations"), engine: vEngine },
  returns: v.null(),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.id);
    const job = conversation?.jobId ? await ctx.db.get(conversation.jobId) : null;
    if (conversation?.codexRunnerId && job?.builtin) await pickRunner(ctx, conversation, args.engine);
    return null;
  },
});

// Adapted from vercel/eve (Apache-2.0): packages/eve/src/execution/session/input-queue.ts
/**
 * Whether a new message joins the running turn instead of waiting behind it:
 * only when it asks to steer, and only into a reply that is not being stopped,
 * is not a compaction, which cannot be steered, and runs on the same engine.
 * The runner then steers as its engine can, or queues it (runner/engine.ts).
 */
function isSteering(policy: "steer" | "queue" | undefined, running: Doc<"codexTurns"> | null, engine: EngineKind): running is Doc<"codexTurns"> {
  // A memory checkpoint or the flush before /reset is not a reply the owner's words could join (queue.steerable).
  return (policy ?? "queue") === "steer" && steerable(running, engine);
}

/** Reserve the turn before asynchronous recall, routing or media preparation. */
export const prepareTurn = internalMutation({
  args: { conversationId: v.id("conversations"), prompt: v.string(), queue: v.optional(v.boolean()), hidden: v.optional(v.boolean()) },
  handler: async (ctx, args): Promise<Id<"codexTurns">> => {
    const chat = await ctx.db.get(args.conversationId);
    if (!chat) throw new Error("This chat was deleted.");
    if (chat.projectId && (await ctx.db.get(chat.projectId))?.workspaceRequestId) throw new ArgumentError("Wait for this project's workspace to finish moving.");
    const engine = await engineFor(ctx, chat);
    const running = await ctx.db.query("codexTurns").withIndex("by_conversation_status", q => q.eq("conversationId", chat._id).eq("status", "running")).first();
    const queued = await ctx.db.query("codexTurns").withIndex("by_conversation_status", q => q.eq("conversationId", chat._id).eq("status", "queued")).collect();
    const steers = await ctx.db.query("codexSteers").withIndex("by_conversation_status", q => q.eq("conversationId", chat._id).eq("status", "pending")).collect();
    const createdAt = Math.max(Date.now(), ...queued.map(turn => Math.max(turn.createdAt, queuePosition(turn)) + 1), ...steers.map(steer => steer.createdAt + 1));
    const runId = await ctx.runMutation(internal.runs.start, { conversationId: chat._id, prompt: args.prompt });
    return await ctx.db.insert("codexTurns", {
      conversationId: chat._id, runId, prompt: args.prompt, instructions: "", engine: engine ?? undefined,
      preparing: true, status: "queued", createdAt,
      ...(args.hidden ? { hidden: true } : {}),
      ...(!args.queue && engine && isSteering("steer", running, engine) ? { steerTarget: running._id } : {}),
    });
  },
});

export const preparation = internalQuery({
  // A successful steer replaces/deletes its reservation. Replays may carry that old id.
  args: { id: v.string() },
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("codexTurns", args.id);
    const turn = id ? await ctx.db.get(id) : null;
    return turn?.preparing && turn.status === "queued" ? turn : null;
  },
});

/** Preparation still at work, such as on a long voice note (recovery.sweep). */
export const preparingAlive = internalMutation({
  args: { id: v.id("codexTurns") },
  handler: async (ctx, args) => {
    const turn = await ctx.db.get(args.id);
    if (turn?.preparing && turn.status === "queued") await ctx.db.patch(turn._id, { lastHeartbeatAt: Date.now() });
    return null;
  },
});

/** The message as preparation has made it so far: what was heard in its voice note, shown while it waits. */
export const notePreparing = internalMutation({
  args: { id: v.string(), prompt: v.string() },
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("codexTurns", args.id);
    const turn = id ? await ctx.db.get(id) : null;
    if (!turn?.preparing || turn.status !== "queued") return null;
    await ctx.db.patch(turn._id, { prompt: args.prompt });
    await ctx.db.patch(turn.runId, { prompt: args.prompt.slice(0, 2000) });
    return null;
  },
});

/** A late preparation failure cannot overwrite Stop, Remove, or a completed handoff. */
export const failPreparation = internalMutation({
  args: { id: v.string(), error: v.string(), errorCode: v.optional(vTurnErrorCode) },
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("codexTurns", args.id);
    const turn = id ? await ctx.db.get(id) : null;
    if (!turn?.preparing || turn.status !== "queued") return null;
    await ctx.db.patch(turn._id, { preparing: undefined, status: "error", error: args.error, errorCode: args.errorCode, finishedAt: Date.now() });
    await ctx.scheduler.runAfter(0, internal.codex.finalizeTurn, { id: turn._id });
    return null;
  },
});

/**
 * Hand a message to the chat's engine. With the "steer" policy, a message sent
 * while the chat's reply is running joins that reply (see codexSteers);
 * otherwise, and for "queue", it becomes a turn of its own behind whatever is
 * running.
 */
export const enqueueTurn = internalMutation({
  args: {
    reactionEvent: v.optional(v.boolean()),
    conversationId: v.id("conversations"),
    runId: v.id("runs"),
    prompt: v.string(),
    history: v.optional(v.string()),
    instructions: v.string(),
    recalled: v.optional(v.string()),
    recallDigest: v.optional(v.string()),
    projectDigest: v.optional(v.string()),
    flush: v.optional(v.boolean()),
    /** A memory checkpoint (brain.checkpoint): quiet, and nothing is saved to the chat. */
    checkpoint: v.optional(v.boolean()),
    /** The prompt is not the owner's: only the reply is saved to the chat (see finalizeTurn). */
    hidden: v.optional(v.boolean()),
    /** A chat with someone other than the owner: the runner gives the engine no shell, files or computer. */
    guest: v.optional(v.boolean()),
    /** There, the message that started the turn and may be reacted to (reactions.ts, guestTarget). */
    guestMessage: v.optional(vGuestMessage),
    /** The engine to run on, which `model` is one of. Unset: the chat's own, else the owner's default. */
    engine: v.optional(vEngine),
    model: v.optional(v.string()),
    /** The reasoning effort for the turn, already checked against the model (commands.turnEffort). */
    effort: v.optional(v.string()),
    access: v.optional(vAccess),
    attachments: v.optional(v.array(vTurnAttachment)),
    policy: v.optional(v.union(v.literal("steer"), v.literal("queue"))),
    preparingId: v.optional(v.string()),
    route: v.optional(vRoute),
    /** What starts it came from outside (an event's email or file): it starts as having read outside content (mcp.ts). */
    outside: v.optional(v.boolean()),
    /** A built-in job's run: a new session with no earlier chat to read (jobs.run). */
    stateless: v.optional(v.boolean()),
  },
  returns: v.union(v.id("codexTurns"), v.id("codexSteers")),
  handler: async (ctx, args) => {
    // Paused, nothing new is queued or joins a reply: it would only run later, by surprise (pause.ts).
    if (isInteractiveInput(args.prompt)) args.outside = true;
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) throw new Error("This chat was deleted.");
    // A repeated durable handoff for the same run owns the original message.
    const previous = await ctx.db.query("codexTurns").withIndex("by_run", q => q.eq("runId", args.runId)).first();
    if (previous && (!previous.preparing || previous.status !== "queued")) return previous._id;
    const previousSteer = await ctx.db.query("codexSteers").withIndex("by_run", q => q.eq("runId", args.runId)).first();
    if (previousSteer) return previousSteer._id;
    if (previous && !args.preparingId) throw new Error("This message is still being prepared.");
    const preparing = args.preparingId && previous?._id === args.preparingId ? previous : null;
    if (args.preparingId && (!preparing || preparing._id !== previous?._id || preparing.conversationId !== conversation._id)) throw new Error("This message is no longer waiting for preparation.");
    await assertRunning(ctx);
    if (preparing && args.route) await ctx.db.patch(args.runId, { route: args.route });
    await assertQueueRoom(ctx, conversation, { ...(preparing ? { turnId: preparing._id } : { prompt: args.prompt }) });
    const running = preparing ? preparing.steerTarget ? await ctx.db.get(preparing.steerTarget) : null : await ctx.db.query("codexTurns")
      .withIndex("by_conversation_status", (q) => q.eq("conversationId", args.conversationId).eq("status", "running"))
      .first();
    // Perry never picks an engine for the owner: with none for the chat and no default chosen, it asks.
    const engine = args.engine ?? await engineFor(ctx, conversation);
    if (!engine) throw new Error(NO_ENGINE);
    const task = conversation.taskId ? await ctx.db.get(conversation.taskId) : null;
    const job = conversation.jobId ? await ctx.db.get(conversation.jobId) : null;
    // A web chat made before the owner chose keeps the engine of its first turn, as one made after would have.
    if (conversation.channel === "web" && !conversation.engine && !conversation.jobId && !conversation.taskId && !conversation.contactId) {
      await ctx.db.patch(conversation._id, { engine });
    }
    const message = {
      engine,
      conversationId: args.conversationId,
      runId: args.runId,
      prompt: args.prompt,
      history: args.history,
      instructions: args.instructions,
      recalled: args.recalled || undefined,
      ...(args.reactionEvent ? { reactionEvent: true } : {}),
      recallDigest: args.recallDigest,
      projectDigest: args.projectDigest,
      ...(args.flush ? { flush: true } : {}),
      ...(args.checkpoint ? { checkpoint: true } : {}),
      ...(args.hidden || preparing?.hidden ? { hidden: true } : {}),
      // Every turn in a chat with someone else is one, whoever queued it.
      ...(args.guest || conversation.contactId ? { guest: true } : {}),
      ...(conversation.contactId && args.guestMessage ? { guestMessage: args.guestMessage } : {}),
      preparation: Boolean(task?.initiative && !task.initiative.ownerDirectedAt) || isHeartbeat(job) || Boolean(job?.routine),
      requestedModel: args.model,
      requestedEffort: args.effort,
      access: args.access,
      attachments: args.attachments,
      createdAt: preparing?.createdAt ?? Date.now(),
    };
    if (running?.status === "running" && isSteering(args.policy, running, engine)) {
      // A competing instruction must not execute the earlier selection
      // while the runner is deciding whether it can apply the steer.
      if (running.readPlan && (args.prompt !== running.prompt || args.outside || args.attachments?.length)) {
        await ctx.db.patch(running._id, { readPlan: { ...running.readPlan, until: 0 } });
      }
      if (args.outside || args.attachments?.length) await ctx.db.patch(running._id, { outsideAt: running.outsideAt ?? Date.now() });
      // The running turn already carries recalled memory; a steer adds only the message.
      const { recalled: _recalled, recallDigest: _digest, projectDigest: _project, flush: _flush, checkpoint: _checkpoint, guest: _guest, guestMessage: _message, ...steer } = message;
      const id = await ctx.db.insert("codexSteers", { ...steer, ...(args.outside || args.attachments?.length ? { outsideAt: Date.now() } : {}), turnId: running._id, runnerId: running.runnerId!, status: "pending" });
      if (preparing) await ctx.db.delete(preparing._id);
      if (!preparing) await takeFromOutbox(ctx, conversation, args.prompt);
      return id;
    }
    const runnerId = await pickRunner(ctx, conversation, engine);
    if (!runnerId) {
      const failure = await noRunnerFailure(ctx, conversation, engine);
      throw new ConvexError(failure);
    }
    // A memory checkpoint or flush saves what the chat said so far: when the chat read something from outside, so did it (#136).
    const outside = args.outside || Boolean(args.attachments?.length) || ((args.checkpoint || args.flush) && await readOutside(ctx, args.conversationId));
    const waiting = conversation.channel === "web" && !conversation.contactId && !conversation.jobId && !conversation.taskId && !args.checkpoint && !args.flush
      ? await resetWaitFor(ctx, engine) : undefined;
    const ready = { ...message, runnerId, status: "queued" as const, ...(waiting ? { waiting } : {}), ...(outside ? { outsideAt: Date.now() } : {}), ...(args.stateless ? { stateless: true } : {}) };
    const id = preparing ? preparing._id : await ctx.db.insert("codexTurns", ready);
    if (preparing) await ctx.db.patch(id, { ...ready, preparing: undefined, steerTarget: undefined });
    if (waiting) await ctx.scheduler.runAt(waiting.until, internal.routing.releaseResetWait, { id, until: waiting.until });
    if (!preparing) await takeFromOutbox(ctx, await ctx.db.get(args.conversationId), args.prompt);
    return id;
  },
});

/** Why no runner can take the chat's turn, and what to do about it. */
export async function noRunner(ctx: MutationCtx, conversation: Doc<"conversations">, engine: EngineKind): Promise<string> {
  return (await noRunnerFailure(ctx, conversation, engine)).detail;
}

async function noRunnerFailure(ctx: MutationCtx, conversation: Doc<"conversations">, engine: EngineKind): Promise<{ errorCode: "offline" | "engine_old" | "engine_failed"; detail: string }> {
  let pinned = conversation.codexRunnerId ? await ctx.db.get(conversation.codexRunnerId) : null;
  // Removed and connected again since, its computer is there under a new runner (pickRunner): what stops it there is the reason.
  const was = pinned;
  if (was?.revoked && was.hostname) pinned = (await ctx.db.query("runners").order("desc").take(20)).find((runner) => isOnline(runner) && runner.hostname === was.hostname && runner.platform === was.platform) ?? was;
  // An engine too old for Perry says so, with the command that updates it, whether or not it is signed in.
  const old = (runner: Doc<"runners">) => {
    const update = tooOld(runner, engine);
    return update && refusal(ENGINE_LABELS[engine], update, runner.name);
  };
  if (conversation.contactId && (await ctx.db.query("runners").order("desc").take(20)).some((runner) => isOnline(runner) && engineUsable(runner, engine) && !engineLockable(runner, engine))) {
    return { errorCode: "engine_failed", detail: `${ENGINE_LABELS[engine]} can't be locked down for a chat with someone else, so it doesn't run one.` };
  }
  if (pinned && isOnline(pinned)) {
    const detail = old(pinned);
    return detail ? { errorCode: "engine_old", detail } : { errorCode: "engine_failed", detail: `${ENGINE_LABELS[engine]} isn't signed in on ${pinned.name}. Sign in to it in Settings → Engines, or pick a model from another engine.` };
  }
  // A folder job keeps to its computer even once that is removed (runner.revokeRunner): starting Perry there won't help.
  if (pinned?.revoked && conversation.jobId && (await ctx.db.get(conversation.jobId))?.trigger?.kind === "folder") {
    return { errorCode: "offline", detail: `This job watches a folder on ${pinned.name}, which was removed from Perry, and it doesn't run on another computer. Connect ${pinned.name} again, or delete this job and make a new one.` };
  }
  if (!conversation.codexRunnerId) {
    const outdated = (await ctx.db.query("runners").order("desc").take(20)).filter(isOnline).map(old).find(Boolean);
    if (outdated) return { errorCode: "engine_old", detail: outdated };
  }
  return { errorCode: "offline", detail: conversation.codexRunnerId
    ? "This chat's computer is offline. Open Perry on it to continue. If it's open, choose Troubleshooting, then Restart Perry, in its menu."
    : "Sign in to an engine in Settings → Engines, and check that Perry is open on the computer it's on." };
}

/**
 * A steer that could not join its turn becomes an ordinary turn of its own,
 * queued behind it; one the owner stopped along with its turn ends at once.
 */
export async function queueSteer(ctx: MutationCtx, steer: Doc<"codexSteers">, given: { error?: string; stopped?: boolean } = {}) {
  // Recovery and runner acknowledgement may both hold a stale copy.
  const current = await ctx.db.get(steer._id);
  if (!current || current.status !== "pending") return;
  steer = current;
  // The pending steer reserved its own fallback slot. Legacy overfull queues
  // fail this message through normal finalization instead of growing further.
  const chat = await ctx.db.get(steer.conversationId);
  const full = chat && await waitingCount(ctx, chat, { steerId: steer._id }) >= MAX_QUEUED_PER_CHAT;
  const outcome = !given.stopped && await pausedAt(ctx) ? { ...given, stopped: true } : given;
  const rejected = !outcome.stopped && full;
  const queuedTurnId = await ctx.db.insert("codexTurns", {
    engine: steer.engine,
    runnerId: steer.runnerId,
    conversationId: steer.conversationId,
    runId: steer.runId,
    prompt: steer.prompt,
    ...(steer.outsideAt !== undefined || isInteractiveInput(steer.prompt) ? { outsideAt: steer.outsideAt ?? Date.now() } : {}),
    ...(steer.hidden ? { hidden: true } : {}),
    history: steer.history,
    instructions: steer.instructions,
    preparation: steer.preparation,
    requestedModel: steer.requestedModel,
    requestedEffort: steer.requestedEffort,
    access: steer.access,
    attachments: steer.attachments,
    createdAt: steer.createdAt,
    ...(outcome.stopped ? { status: "done", stopped: true, finishedAt: Date.now() } : rejected ? { status: "error", error: QUEUE_FULL, errorCode: "engine_failed", finishedAt: Date.now() } : { status: "queued" }),
  });
  await ctx.db.patch(steer._id, { status: "queued", queuedTurnId, error: outcome.error?.slice(0, 500) });
  if (outcome.stopped || rejected) await ctx.scheduler.runAfter(0, internal.codex.finalizeTurn, { id: queuedTurnId });
}

/** Every steer of a turn still waiting for the runner. */
const pendingSteersOf = (ctx: MutationCtx, turnId: Id<"codexTurns">) => ctx.db.query("codexSteers")
  .withIndex("by_turn_status", (q) => q.eq("turnId", turnId).eq("status", "pending"))
  .collect();

/**
 * Whether another of the chat's turns goes first: one running, or one queued ahead of it (earlier reset work keeps
 * its place even while its continuation action is between the durable wait and the next queued attempt). claimTurn
 * refuses such a turn, and queuedTurns leaves it out until it can start.
 */
async function heldBack(ctx: Pick<QueryCtx, "db">, job: Doc<"codexTurns">): Promise<boolean> {
  const running = await ctx.db.query("codexTurns")
    .withIndex("by_conversation_status", (q) => q.eq("conversationId", job.conversationId).eq("status", "running"))
    .first();
  if (running) return true;
  for (const status of ["queued", "error"] as const) {
    const ahead = await ctx.db.query("codexTurns").withIndex("by_conversation_status", q => q.eq("conversationId", job.conversationId).eq("status", status)).collect();
    if (ahead.some(turn => turn._id !== job._id && turn.finalizedAt === undefined
      && (status === "queued" || turn.retrying) && byQueuePosition(turn, job) < 0)) return true;
  }
  return false;
}

export const queuedTurns = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    // Paused, the runner is given nothing to start.
    if (await pausedAt(ctx)) return [];
    const queued = await ctx.db.query("codexTurns")
      .withIndex("by_runner_status", (q) => q.eq("runnerId", runner._id).eq("status", "queued"))
      .filter(q => q.eq(q.field("waiting"), undefined))
      .order("asc").take(20);
    const available = await Promise.all(queued.map(async turn => {
      const chat = await ctx.db.get(turn.conversationId);
      if (chat?.projectId && (await ctx.db.get(chat.projectId))?.workspaceRequestId) return null;
      // Held back as claimTurn would hold it: listed once it can start, so the runner hears of it then. A turn listed
      // while another of its chat's still runs (on another computer, say, whose end has not synced here yet) was
      // refused once and then never offered again, as the list did not change when the other ended.
      return await heldBack(ctx, turn) ? null : turn;
    }));
    return available.filter(turn => turn !== null).sort(byQueuePosition);
  },
});

/** Running turns of this runner that the owner asked to stop. */
export const stopRequests = query({
  args: { token: v.string() },
  handler: async (ctx, args): Promise<string[]> => {
    const runner = await authenticate(ctx, args.token);
    const running = await ctx.db.query("codexTurns")
      .withIndex("by_runner_status", (q) => q.eq("runnerId", runner._id).eq("status", "running"))
      .take(20);
    return running.filter((job) => job.stopRequested).map((job) => job._id);
  },
});

/** How long past its usual limits each of this runner's running turns may go, by turn: the agent asked (take_longer). */
export const turnPatience = query({
  args: { token: v.string() },
  handler: async (ctx, args): Promise<Record<string, number>> => {
    const runner = await authenticate(ctx, args.token);
    const running = await ctx.db.query("codexTurns")
      .withIndex("by_runner_status", (q) => q.eq("runnerId", runner._id).eq("status", "running"))
      .take(20);
    return Object.fromEntries(running.filter((job) => job.patienceUntil).map((job) => [job._id, job.patienceUntil!]));
  },
});

/**
 * The access each of this runner's running turns' chats is on now, by turn.
 * The owner can change it while a turn runs; the runner hands the change to
 * the turn's engine (Engine.setAccess), and approvals already read it live.
 */
export const turnAccess = query({
  args: { token: v.string() },
  handler: async (ctx, args): Promise<Record<string, Access>> => {
    const runner = await authenticate(ctx, args.token);
    const running = await ctx.db.query("codexTurns")
      .withIndex("by_runner_status", (q) => q.eq("runnerId", runner._id).eq("status", "running"))
      .take(20);
    const entries = await Promise.all(running.map(async (job) => [job._id, (await ctx.db.get(job.conversationId))?.access ?? "supervised"] as const));
    return Object.fromEntries(entries);
  },
});

/** The agent's own turn needs longer than the runner usually allows: up to TAKE_LONGER_MAX_MIN from now, each time asked. */
export const takeLonger = internalMutation({
  args: { turnId: v.id("codexTurns"), minutes: v.number(), why: v.string() },
  returns: v.object({ until: v.number() }),
  handler: async (ctx, args) => {
    const turn = await ctx.db.get(args.turnId);
    if (!turn || turn.status !== "running") throw new Error("This turn is not running.");
    const until = Math.max(turn.patienceUntil ?? 0, Date.now() + Math.min(Math.max(args.minutes, 1), TAKE_LONGER_MAX_MIN) * 60_000);
    await ctx.db.patch(turn._id, { patienceUntil: until, patienceWhy: args.why.slice(0, 200) });
    return { until };
  },
});

/** Messages the owner sent into this runner's running turns, for it to steer Codex with. */
export const pendingSteers = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const steers = (await ctx.db.query("codexSteers")
      .withIndex("by_runner_status", (q) => q.eq("runnerId", runner._id).eq("status", "pending"))
      .take(50)).sort((a, b) => a.createdAt - b.createdAt || a._creationTime - b._creationTime);
    const seen = new Set<Id<"codexTurns">>();
    const ready = [];
    for (const steer of steers) {
      // One acknowledgement at a time per reply, including messages still preparing.
      if (seen.has(steer.turnId)) continue;
      seen.add(steer.turnId);
      const preparing = await ctx.db.query("codexTurns").withIndex("by_conversation_status", q => q.eq("conversationId", steer.conversationId).eq("status", "queued")).collect();
      if (preparing.some(turn => turn.preparing && turn.steerTarget === steer.turnId && queuePosition(turn) < steer.createdAt)) continue;
      ready.push({ _id: steer._id, turnId: steer.turnId, prompt: steer.prompt.replace(ATTACHMENTS_MARKER, ""), attachments: steer.attachments });
    }
    return ready;
  },
});

/**
 * The runner's answer for a steer: Codex took it into the running turn, or it
 * could not ("no active turn", a turn id mismatch), and it is queued instead.
 */
export const ackSteer = mutation({
  args: { token: v.string(), id: v.id("codexSteers"), applied: v.boolean(), late: v.optional(v.boolean()), error: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const steer = await ctx.db.get(args.id);
    if (!steer || steer.runnerId !== runner._id || steer.status !== "pending") return null;
    if (args.applied) await ctx.db.patch(steer._id, { status: "applied", appliedAt: Date.now(), ...(args.late ? { late: true } : {}) });
    else await queueSteer(ctx, steer, { error: args.error });
    return null;
  },
});

/**
 * Stop a chat's turns: a running one is flagged and its runner interrupts
 * Codex, keeping what it produced; one still queued ends right away.
 */
export const requestStop = internalMutation({
  args: { conversationId: v.id("conversations") },
  returns: v.number(),
  handler: async (ctx, args) => await stopTurns(ctx, args.conversationId),
});

/** /stop for one chat, and Pause Perry for every chat (pause.ts). How many turns it stopped. */
export async function stopTurns(ctx: MutationCtx, conversationId: Id<"conversations">): Promise<number> {
  await ctx.runMutation(internal.approvals.stopPrepared, { conversationId });
  let stopped = await discardPending(ctx, conversationId);
  for (const status of ["running", "queued", "error"] as const) {
    const turns = await ctx.db.query("codexTurns")
      .withIndex("by_conversation_status", (q) => q.eq("conversationId", conversationId).eq("status", status))
      .collect();
    for (const job of turns) {
      // The routing gap is still part of the active run and must obey /stop.
      if (status === "error" && (!job.retrying || job.finalizedAt !== undefined)) continue;
      // A /compact is not a reply, and Codex finishes it quickly on its own.
      if (job.kind === "compact") continue;
      await ctx.runMutation(internal.approvals.cancelForTurn, { turnId: job._id });
      if (status === "running") {
        await ctx.db.patch(job._id, { stopRequested: true });
        // A message sent into the reply stops with it, but stays in the chat.
        for (const steer of await pendingSteersOf(ctx, job._id)) await queueSteer(ctx, steer, { stopped: true });
      } else {
        await ctx.db.patch(job._id, { status: "done", stopped: true, retrying: undefined, waiting: undefined, error: undefined, errorCode: undefined, finishedAt: Date.now() });
        await ctx.scheduler.runAfter(0, internal.codex.finalizeTurn, { id: job._id });
      }
      stopped += 1;
    }
  }
  return stopped;
}

/**
 * /compact: ask the chat's engine to summarise its session so it carries less
 * context. It waits in the chat's queue like a turn, so it never runs while a
 * reply is being written. Null when the chat has no engine session yet.
 */
export const requestCompact = internalMutation({
  args: { conversationId: v.id("conversations") },
  returns: v.union(v.null(), v.id("codexTurns")),
  handler: async (ctx, args) => {
    await assertRunning(ctx);
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) throw new Error("This chat was deleted.");
    const engine = await engineFor(ctx, conversation);
    if (!engine || !resumeOf(conversation, engine)) return null;
    await assertQueueRoom(ctx, conversation);
    const runnerId = await pickRunner(ctx, conversation, engine);
    // Only the runner's engine holds the session; answering without the computer cannot compact it.
    if (!runnerId) {
      const failure = await noRunnerFailure(ctx, conversation, engine);
      throw new ConvexError(failure);
    }
    // A built-in job's chat whose computer is offline moved to another one, and let go of the session it held: nothing to compact.
    const moved = await ctx.db.get(conversation._id);
    if (!moved || !resumeOf(moved, engine)) return null;
    const runId = await ctx.db.insert("runs", { conversationId: conversation._id, prompt: "/compact", status: "running", startedAt: Date.now() });
    return await ctx.db.insert("codexTurns", {
      engine,
      runnerId,
      conversationId: conversation._id,
      runId,
      kind: "compact",
      prompt: "/compact",
      instructions: "",
      ...(conversation.contactId ? { guest: true } : {}),
      // An engine that compacts with a turn summarises on the chat's model, not its own default.
      requestedModel: conversation.model,
      status: "queued",
      createdAt: Date.now(),
    });
  },
});

export const runningTurns = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    return await ctx.db.query("codexTurns")
      .withIndex("by_runner_status", (q) => q.eq("runnerId", runner._id).eq("status", "running"))
      .take(20);
  },
});

/**
 * The chat so far, for a session that takes over from one the engine no longer has. In a project, the project's
 * block comes first: the turn left it out when the lost session had it already (brain.prepareTurn).
 */
export const sessionHistory = query({
  args: { token: v.string(), id: v.id("codexTurns") },
  handler: async (ctx, args): Promise<string | null> => {
    const runner = await authenticate(ctx, args.token), turn = await ctx.db.get(args.id);
    if (!turn || turn.runnerId !== runner._id || turn.status !== "running") throw new Error("This session is unavailable.");
    const chat = await ctx.db.get(turn.conversationId);
    const threadId = chat ? ctx.db.normalizeId("agentThreads", chat.threadId) : null;
    if (!chat || !threadId) return null;
    const about: string | null = turn.guest ? null : await ctx.runQuery(internal.projects.forTurn, { conversationId: chat._id });
    const project = about && !turn.recalled?.includes(about) ? about : undefined;
    const first = await ctx.db.query("agentMessages").withIndex("by_thread_order", q => q.eq("threadId", threadId)).order("asc").take(8);
    const recent = await ctx.db.query("agentMessages").withIndex("by_thread_order", q => q.eq("threadId", threadId)).order("desc").take(150);
    const seen = new Set(first.map(message => message._id));
    const older = recent.length === 150 && first.some(message => !recent.some(item => item._id === message._id))
      ? [{ message: { role: "assistant" }, text: `[Messages between the opening and recent history are available through read_chat, chatId ${chat._id}, cursor ${recent.at(-1)!.order}.]` }] : [];
    const history = handoffText([...first, ...older, ...recent.reverse().filter(message => !seen.has(message._id))], chat._id);
    return [project, history].filter(Boolean).join("\n\n") || null;
  },
});

/** A chat's tool grant as the runner picks it: 32 random bytes, hex. */
const CHAT_GRANT = /^[0-9a-f]{64}$/;

export const claimTurn = mutation({
  /**
   * grant: the chat's grant a runner already gave its engine session (runner/index.ts grantFor), so the
   * session it keeps warm between turns goes on calling Perry's tools with the same headers. It is good only
   * while one of this chat's turns runs on this runner (mcpAccess); a new one is minted when none is given.
   */
  args: { token: v.string(), id: v.id("codexTurns"), grant: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const job = await ctx.db.get(args.id);
    const engine = job?.engine;
    if (!job || !engine || job.runnerId !== runner._id || job.status !== "queued" || job.preparing || job.waiting || !engineReady(runner, engine)) return null;
    // Paused: nothing starts. A turn claimed just before the pause is running, and the pause stops it.
    if (await pausedAt(ctx)) return null;
    const conversation = await ctx.db.get(job.conversationId);
    if (!conversation) return null;
    const project = conversation.projectId ? await ctx.db.get(conversation.projectId) : null;
    if (project?.workspaceRequestId) return null;
    const projectRunner = project?.workspace?.runnerId ?? project?.runnerId;
    if (projectRunner && projectRunner !== runner._id) return null;
    if (await heldBack(ctx, job)) return null;
    const now = Date.now();
    // The chat's session, when it is on this turn's engine; a chat moved to another engine since starts one.
    const resumeCursor = resumeOf(conversation, engine)?.cursor;
    const mcpGrant = args.grant && CHAT_GRANT.test(args.grant) ? args.grant : randomBytes(32).toString("hex");
    const ownerTasks = ownersMessage(job, conversation) ? await answerable(ctx, conversation._id) : undefined;
    const selected = ownerTasks && !job.attachments?.length ? await readPlan(ctx, job.prompt, runner._id, now) : undefined;
    await ctx.db.patch(job._id, { status: "running", startedAt: now, lastHeartbeatAt: now, unresponsiveAt: undefined, sessionCursor: resumeCursor, mcpGrantHash: createHash("sha256").update(mcpGrant).digest("hex"), ownerTasks, readPlan: selected });
    // Perry acknowledges the owner's message itself, so the engine spends no step on it; settled as the turn ends (finalizeTurn).
    if (!job.hidden && !job.reactionEvent && !job.checkpoint && !job.flush && !job.guest && !job.preparation && !job.webReaction
      && !await ctx.runMutation(internal.reactions.reactWeb, { turnId: job._id, emoji: ACK })
      && !conversation.contactId && !conversation.jobId && !conversation.taskId) {
      await ctx.scheduler.runAfter(0, internal.reactions.react, { turnId: job._id, emoji: ACK });
    }
    const prompt = job.prompt.replace(ATTACHMENTS_MARKER, "");
    // Routing's pick of model, not the owner's: an engine that no longer offers it runs the turn on its own model.
    const route = (await ctx.db.get(job.runId))?.route;
    // The local style notes are never copied into the synced turn or its retries. The owner's own scheduled
    // jobs (such as drafting inbox replies) get them; built-in jobs are stateless and do not.
    const writing = job.guest || conversation.contactId || job.preparation || job.stateless || job.hidden || job.flush || job.checkpoint
      ? "" : writingInstructions(await preferences(ctx));
    return {
      ...job,
      recalled: writing ? [job.recalled, writing].filter(Boolean).join("\n\n") : job.recalled,
      ...(job.requestedModel && route?.model === job.requestedModel && route.by !== "owner" ? { modelFallback: true } : {}),
      prompt: job.resetResumes ? `Continue the previous request after the usage reset. Use the recorded progress and do not repeat completed actions.\n\nOriginal owner request:\n${prompt}` : prompt,
      mcpGrant,
      ...(conversation.projectId ? { projectId: conversation.projectId, cwd: project?.workspace?.path } : {}),
      history: job.history ?? (resumeCursor || job.stateless ? undefined : await historyOf(ctx, conversation)),
      engine,
      // Older runners already honor guest lockdown; keep native tools disabled even before they understand preparation.
      // MCP owner/guest context is resolved separately from the persisted turn and conversation.
      guest: job.guest || Boolean(conversation.contactId) || job.preparation,
      preparation: job.preparation,
      resumeCursor,
      // The chat's access now, not when the turn was queued: the owner may have changed it since.
      access: conversation.access ?? "supervised",
      // What a runner from before engines resumes Codex with.
      codexThreadId: engine === "codex" ? resumeCursor : undefined,
      channel: conversation.channel,
      // No extra runner request while suggestions are off. suggestions.context rechecks eligibility after delivery.
      suggest: conversation.channel === "web" && Boolean((await ctx.db.query("installation").unique())?.suggestSince),
      // Relative: the runner reaches the server at its own address for it, which may be over Tailscale.
      mcpUrl: "/api/backend/http/mcp",
    };
  },
});

/**
 * The engine started a session for the chat (it had none): its next turns
 * resume it. A chat moved to another engine since this turn was queued keeps
 * its own.
 */
async function recordSession(ctx: MutationCtx, token: string, id: Id<"codexTurns">, cursor: string, version: number, replaces?: string) {
  const runner = await authenticate(ctx, token);
  const job = await ctx.db.get(id);
  if (!job || job.runnerId !== runner._id || job.status !== "running") return;
  const conversation = await ctx.db.get(job.conversationId);
  const engine = job.engine;
  if (job.sessionCursor && job.sessionCursor !== cursor && job.sessionCursor !== replaces) throw new Error("This turn already has another native session.");
  await ctx.db.patch(job._id, { sessionCursor: cursor });
  if (!conversation || !engine || (await engineFor(ctx, conversation)) !== engine) return;
  // A chat moved to another computer since (use_computer) starts afresh there: a session on this one is not its.
  if (conversation.codexRunnerId && conversation.codexRunnerId !== runner._id) return;
  const current = resumeOf(conversation, engine);
  // A new session may take over only from the one the chat has: an engine that lost it says which.
  if (current && current.cursor !== cursor && current.cursor !== replaces) throw new Error(`Chat already has another ${ENGINE_LABELS[engine]} session.`);
  await ctx.db.patch(conversation._id, {
    resume: { engine, cursor, version },
    // Kept for Codex chats, so a runner or check from before engines still finds the thread.
    ...(engine === "codex" ? { codexThreadId: cursor } : {}),
  });
}

export const setResume = mutation({
  args: { token: v.string(), id: v.id("codexTurns"), cursor: v.string(), version: v.optional(v.number()), replaces: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await recordSession(ctx, args.token, args.id, args.cursor, args.version ?? 1, args.replaces);
    return null;
  },
});

/** A Codex thread, as a runner from before engines reports it. */
export const setThread = mutation({
  args: { token: v.string(), id: v.id("codexTurns"), threadId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await recordSession(ctx, args.token, args.id, args.threadId, 1);
    return null;
  },
});

/** The engine has started the turn; its id is what a steer is checked against. */
export const setCodexTurn = mutation({
  args: { token: v.string(), id: v.id("codexTurns"), codexTurnId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const job = await ctx.db.get(args.id);
    if (!job || job.runnerId !== runner._id || job.status !== "running") return null;
    await ctx.db.patch(job._id, { codexTurnId: args.codexTurnId });
    return null;
  },
});

/**
 * The engine couldn't reach its service and will try the turn again (issue
 * #395): the chat hears once that the reply comes later. The web chat shows it
 * among the turn's steps; the owner's Telegram or WhatsApp chat gets it as a
 * message of its own, ahead of the reply. The step is what makes it once a turn.
 */
export const noticeTurn = mutation({
  args: { token: v.string(), id: v.id("codexTurns"), notice: v.literal("unreachable") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const job = await ctx.db.get(args.id);
    if (!job || job.runnerId !== runner._id || job.status !== "running" || job.stopRequested) return null;
    const run = await ctx.db.get(job.runId);
    if (!run || run.status !== "running") return null;
    const callId = `${job._id}:notice:${args.notice}`;
    if (await ctx.db.query("runSpans").withIndex("by_run", (q) => q.eq("runId", run._id).eq("callId", callId)).first()) return null;
    const engine = !job.engine ? "the engine" : job.engine === "claude" ? "Claude" : ENGINE_LABELS[job.engine];
    const text = `Can't reach ${engine} right now — I'll reply as soon as the connection is back.`;
    const now = Date.now();
    await ctx.db.insert("runSpans", { runId: run._id, callId, kind: "commentary", name: "Assistant update", status: "ok", startedAt: now, endedAt: now, durationMs: 0, output: text });
    const chat = await ctx.db.get(job.conversationId);
    // The owner's own chats only: not someone else's, a job's or task's, nor a turn nobody reads.
    if (!chat || chat.contactId || chat.jobId || chat.taskId || job.guest || job.preparation || job.flush || job.checkpoint || job.kind === "compact" || await pausedAt(ctx)) return null;
    if (chat.channel === "whatsapp") await queueText(ctx, chat.externalId, text);
    else if (chat.channel === "telegram") await ctx.scheduler.runAfter(0, internal.codex.tellChat, { id: chat._id, text });
    return null;
  },
});

/** A short note to a Telegram or WhatsApp chat, from a mutation (noticeTurn). */
export const tellChat = internalAction({
  args: { id: v.id("conversations"), text: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const chat: Doc<"conversations"> | null = await ctx.runQuery(internal.conversations.getById, { id: args.id });
    if (chat) await tell(ctx, chat, args.text).catch((error) => console.error(`Could not send a note to the chat: ${String(error)}`));
    return null;
  },
});

/** Compatibility for runners that still send cumulative text snapshots. */
export const streamTurn = mutation({
  args: { token: v.string(), id: v.id("codexTurns"), text: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const job = await ctx.db.get(args.id);
    if (!job || job.runnerId !== runner._id || job.status !== "running") return null;
    // Older runners may omit activeTurnIds. Preserve their output liveness,
    // bounded to the check-in cadence instead of invalidating metadata per flush.
    if (Date.now() - (job.lastHeartbeatAt ?? job.startedAt ?? 0) >= 30_000) await recordTurnHeartbeat(ctx, job, Date.now());
    await snapshotStream(ctx, job, args.text);
    return null;
  },
});

export const streamToTelegram = internalAction({
  args: { id: v.id("codexTurns") },
  returns: v.null(),
  handler: async (ctx, args) => deliverTurnInOrder(args.id, async () => {
    const data = await ctx.runQuery(internal.codex.getTurn, args);
    let messageId = data?.job.telegramMessageId;
    try {
      if (data?.job.partial?.trim() && REACTION_ONLY.startsWith(data.job.partial.trim())) return null;
      if (data?.conversation && data.job.partial && data.job.status === "running" && !data.job.finalizedAt) {
        const token: string | null = await ctx.runQuery(internal.secrets.get, { name: "TELEGRAM_BOT_TOKEN" });
        if (messageId) await editDraft(token, data.conversation.externalId, messageId, data.job.partial);
        else messageId = await sendDraft(token, data.conversation.externalId, data.job.partial);
        await ctx.runMutation(internal.reactions.record, { channel: "telegram", externalId: data.conversation.externalId, messageId: String(messageId), text: data.job.partial, isPerry: true });
      }
    } catch (error) {
      console.error(`Could not stream to Telegram: ${String(error)}`);
    } finally {
      await ctx.runMutation(internal.codex.streamedToTelegram, { id: args.id, messageId });
    }
    return null;
  }),
});

export const streamedToTelegram = internalMutation({
  args: { id: v.id("codexTurns"), messageId: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const state = await streamState(ctx, args.id);
    if (state) await ctx.db.patch(state._id, { telegramEditing: false, ...(args.messageId !== undefined ? { telegramMessageId: args.messageId } : {}) });
    else if (await ctx.db.get(args.id)) await ctx.db.patch(args.id, { telegramEditing: false, telegramMessageId: args.messageId });
    return null;
  },
});

/** The runner cuts span input and output to this many bytes; this is the backstop. */
const SPAN_TEXT = 2_048;

/** How a span is listed in the run's tool calls, as gen_ai.tool.name would name it. */
const toolName = (span: { kind: Doc<"runSpans">["kind"]; name: string }) =>
  span.kind === "command" ? "shell"
    : span.kind === "fileChange" ? "apply_patch"
    : span.kind === "webSearch" ? "web_search"
    : span.kind === "imageGeneration" ? "image_generation"
    : span.name;

/**
 * The runner reports what Codex is doing, on the same cadence as the reply:
 * spans that started or finished since the last report, and the turn's token
 * usage so far. A span is keyed by its Codex item id, so a later report of the
 * same item updates it. Every new span but reasoning also lands in the run's
 * tool calls, and each model response counts as one step.
 */
const vTrace = v.object({
  agents: v.optional(v.array(v.object({
    id: v.string(), title: v.optional(v.string()), prompt: v.optional(v.string()), text: v.optional(v.string()), model: v.optional(v.string()),
    updatedAt: v.optional(v.number()),
    status: v.union(v.literal("running"), v.literal("done"), v.literal("failed"), v.literal("cancelled")),
  }))),
  spans: v.array(v.object({
    progress: v.optional(v.boolean()),
    callId: v.string(),
    kind: vSpanKind,
    name: v.string(),
    status: vSpanStatus,
    endedAt: v.optional(v.number()),
    startedAt: v.number(),
    durationMs: v.optional(v.number()),
    input: v.optional(v.string()),
    output: v.optional(v.string()),
    /** The sub-agent that took the step (runSpans.agent); unset for the turn's own. */
    agent: v.optional(v.string()),
  })),
  usage: v.optional(vUsage),
  steps: v.optional(v.number()),
  context: v.optional(v.object({ used: v.number(), window: v.number() })),
});

export const traceTurn = mutation({
  args: { token: v.string(), id: v.id("codexTurns"), ...vTrace.fields },
  returns: v.null(),
  handler: async (ctx, { token, id, ...trace }) => {
    const runner = await authenticate(ctx, token);
    const job = await ctx.db.get(id);
    if (!job || job.runnerId !== runner._id || job.status !== "running") return null;
    // The server records phone actions itself. Never persist a provider's copy of the screen or input.
    await recordTrace(ctx, job, { ...trace, spans: trace.spans.filter(span => span.name !== "phone_use") });
    return null;
  },
});

/**
 * The files a step changed, registered for the local media server, so the
 * chat's step links to each (dashboard.getStep). Only absolute paths, once a
 * run, and none from a change that had a saved value in it: the step hides
 * that value, but the file itself would show it.
 */
async function linkFiles(ctx: MutationCtx, conversationId: Id<"conversations">, runId: Id<"runs">, span: { name: string; input?: string; output?: string }, producer: Id<"runners"> | undefined) {
  if (`${span.input ?? ""}${span.output ?? ""}${span.name}`.includes(HIDDEN)) return;
  const paths = span.name.split(", ").filter((path) => ABSOLUTE_PATH.test(path)).slice(0, 20);
  if (!paths.length) return;
  const messageKey = stepsKey(runId);
  const linked = new Set((await ctx.db.query("chatAttachments")
    .withIndex("by_message", (q) => q.eq("conversationId", conversationId).eq("messageKey", messageKey))
    .collect()).map((row) => row.localPath));
  for (const path of paths) {
    if (linked.has(path)) continue;
    // A file written in Perry's files folder is his, in the Library (library.ts); one elsewhere is only linked.
    await indexInLibrary(ctx, await ctx.db.insert("chatAttachments", { conversationId, messageKey, originRunnerId: producer, originPath: path, localPath: path, ...describePath(path), size: 0, createdAt: Date.now() }));
  }
}

/** Agent updates can outlive their parent turn; runner ownership still applies. */
export const agentProgress = mutation({
  args: { token: v.string(), id: v.id("codexTurns"), agents: vTrace.fields.agents },
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const job = await ctx.db.get(args.id);
    if (!job || job.runnerId !== runner._id) return null;
    await recordAgents(ctx, job, args.agents ?? []);
    return null;
  },
});

async function recordAgents(ctx: MutationCtx, job: Doc<"codexTurns">, agents: NonNullable<Infer<typeof vTrace>["agents"]>) {
  const parent = await ctx.db.get(job.conversationId);
  if (parent) for (const agent of agents.slice(0, 100)) {
    const externalId = `agent:${parent._id}:${agent.id}`;
    const existing = await ctx.db.query("conversations").withIndex("by_channel_external", (q) => q.eq("channel", "web").eq("externalId", externalId)).first();
    const now = Date.now();
    const updatedAt = agent.updatedAt ?? now;
    if (existing?.providerAgent?.updatedAt !== undefined && (updatedAt < existing.providerAgent.updatedAt
      || (updatedAt === existing.providerAgent.updatedAt && existing.providerAgent.status !== "running" && agent.status === "running"))) continue;
    const providerAgent = {
      ...existing?.providerAgent, id: agent.id, runId: existing?.providerAgent?.runId ?? job.runId, status: agent.status, updatedAt,
      startedAt: existing?.providerAgent?.startedAt ?? now,
      ...(agent.status !== "running" ? { finishedAt: existing?.providerAgent?.finishedAt ?? now } : { finishedAt: undefined }),
      ...(agent.prompt ? { prompt: hide(agent.prompt, await savedValues(ctx)).slice(0, 32_768) } : {}),
      ...(agent.text !== undefined ? { text: hide(agent.text, await savedValues(ctx)).slice(0, 100_000) } : {}),
    };
    const update = { providerAgent, lastMessageAt: now, ...(agent.title && (!existing || existing.title === "Agent") ? { title: hide(agent.title, await savedValues(ctx)).slice(0, 160) } : {}), ...(agent.model ? { model: agent.model } : {}) };
    if (existing) await ctx.db.patch(existing._id, update);
    else await ctx.db.insert("conversations", {
      ...update, channel: "web", externalId, threadId: `provider:${agent.id}`, parentConversationId: parent._id,
      title: agent.title ? hide(agent.title, await savedValues(ctx)).slice(0, 160) : "Agent",
      engine: job.engine, codexRunnerId: job.runnerId, ...(parent.projectId ? { projectId: parent.projectId } : {}),
    });
  }
}

/** A provider can omit MCP spans or include sensitive content. Log only the operation, once. */
export const phoneActivity = internalMutation({
  args: { turnId: v.id("codexTurns"), callId: v.string(), action: v.string(), startedAt: v.number(), status: vSpanStatus },
  handler: async (ctx, { turnId, callId, action, startedAt, status }) => {
    const job = await ctx.db.get(turnId);
    if (job) await recordTrace(ctx, job, { spans: [{
      kind: "mcpToolCall", name: "phone_use", input: JSON.stringify({ action }), callId, startedAt, status,
    }] });
  },
});

async function recordTrace(ctx: MutationCtx, job: Doc<"codexTurns">, trace: Infer<typeof vTrace>) {
  await recordAgents(ctx, job, trace.agents ?? []);

  const run = await ctx.db.get(job.runId);
  if (!run || run.status !== "running") return;
  const toolCalls = [...(run.toolCalls ?? [])];
  // use_secret's answer, and a password typed into a sign-in form, are kept out of the trace.
  const values = await savedValues(ctx);
  for (const span of trace.spans) {
    // The server records desktop calls even on engines with no trace. Never duplicate a step or store a provider's preview.
    if (span.kind === "mcpToolCall" && isDesktopTool(span.name)) continue;
    // Provider item ids are local to an engine session. A continuation shares
    // the run, so scope its ids to the turn before looking up persisted steps.
    const callId = job.retryOf ? `${job._id}:${span.callId}` : span.callId;
    const end = span.status === "running" ? undefined
      : Math.max(span.startedAt, span.endedAt ?? (span.durationMs === undefined ? Date.now() : span.startedAt + Math.max(0, span.durationMs)));
    const row = {
      ...span,
      callId,
      endedAt: end,
      durationMs: end === undefined ? undefined : end - span.startedAt,
      // A command names what it runs, which can hold a saved value too.
      name: hide(span.name, values).slice(0, 300),
      input: span.input && hide(span.input, values).slice(0, SPAN_TEXT),
      // A command's output keeps its end, as the runner cut it.
      output: span.output && (span.kind === "command" ? hide(span.output, values).slice(-SPAN_TEXT) : hide(span.output, values).slice(0, span.kind === "commentary" ? 32_768 : span.kind === "plan" ? 16_384 : SPAN_TEXT)),
    };
    const existing = await ctx.db.query("runSpans")
      .withIndex("by_run", (q) => q.eq("runId", run._id).eq("callId", callId))
      .first();
    // Old starts, retries and completions cannot reopen or rewrite a finished step.
    if (existing && existing.status !== "running") continue;
    if (row.kind === "fileChange" && row.status === "ok") await linkFiles(ctx, job.conversationId, run._id, row, job.runnerId);
    if (span.progress && span.kind === "commentary" && span.status === "ok" && !span.agent && row.output) {
      await queueProgress(ctx, job._id, callId, row.output);
    }
    if (existing) {
      await ctx.db.patch(existing._id, row);
      continue;
    }
    await ctx.db.insert("runSpans", { runId: run._id, ...row });
    if (span.kind !== "reasoning" && span.kind !== "commentary" && span.kind !== "plan") toolCalls.push(toolName(span));
    // Codex's own web search reads pages too (mcp.ts, outwardAllowed).
    if (span.kind === "webSearch" && job.outsideAt === undefined) await ctx.db.patch(job._id, { outsideAt: Date.now() });
  }
  // How full the chat's Codex thread is, for a memory checkpoint before Codex compacts it (brain.checkpoint).
  if (trace.context && trace.context.window > 0 && !job.checkpoint && !job.flush) {
    await ctx.db.patch(job.conversationId, { contextFill: Math.min(1, trace.context.used / trace.context.window), contextWindow: trace.context.window });
  }
  await ctx.db.patch(run._id, {
    toolCalls,
    ...(trace.usage ? { usage: trace.usage } : {}),
    ...(trace.steps !== undefined ? { steps: trace.steps } : {}),
  });
  // The step it is on, for a phone's Live Activity (liveActivity.ts).
  await touchActivity(ctx, job.conversationId);
}

/** Where a runner uploads media a Codex turn produced, while that turn runs. */
export const mediaUploadUrl = mutation({
  args: { token: v.string(), id: v.id("codexTurns") },
  returns: v.string(),
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const job = await ctx.db.get(args.id);
    if (!job || job.runnerId !== runner._id || job.status !== "running") throw new Error("This Codex turn is not running.");
    return await ctx.storage.generateUploadUrl();
  },
});

/** Repair media from a completed turn produced by an older runner build. */
export const recoverMediaUploadUrl = mutation({
  args: { token: v.string(), id: v.id("codexTurns") },
  returns: v.string(),
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const job = await ctx.db.get(args.id);
    if (!job || job.runnerId !== runner._id || job.status !== "done") {
      throw new Error("Only completed Codex turns can be repaired.");
    }
    return await ctx.storage.generateUploadUrl();
  },
});

export const recoverMedia = mutation({
  args: {
    token: v.string(),
    id: v.id("codexTurns"),
    storageId: v.id("_storage"),
    fileName: v.string(),
    contentType: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const job = await ctx.db.get(args.id);
    if (!job || job.runnerId !== runner._id || job.status !== "done") {
      throw new Error("Only completed Codex turns can be repaired.");
    }
    const stored = await ctx.storage.getMetadata(args.storageId);
    if (!stored) throw new Error("Uploaded media was not found.");
    const mediaKey = `codex-${job._id}`;
    const existing = await ctx.db.query("chatAttachments")
      .withIndex("by_message", (q) => q.eq("conversationId", job.conversationId).eq("messageKey", mediaKey))
      .collect();
    if (!existing.some((item) => item.storageId === args.storageId)) {
      await indexInLibrary(ctx, await ctx.db.insert("chatAttachments", {
        conversationId: job.conversationId,
        messageKey: mediaKey,
        storageId: args.storageId,
        fileName: args.fileName.slice(0, 200),
        contentType: args.contentType || stored.contentType || "image/png",
        size: stored.size,
        createdAt: Date.now(),
      }));
    }
    await ctx.db.patch(job._id, { mediaKey });
    return null;
  },
});

export const cleanTurnError = internalQuery({
  args: { detail: v.string() },
  handler: async (ctx, args) => hide(args.detail, await savedValues(ctx)).slice(0, 2000),
});

export const finishTurn = mutation({
  args: {
    token: v.string(), id: v.id("codexTurns"),
    response: v.optional(v.string()), error: v.optional(v.string()), errorCode: v.optional(vTurnErrorCode), model: v.optional(v.string()),
    /** Codex was interrupted because the owner stopped the turn. */
    stopped: v.optional(v.boolean()),
    /** Codex compacted the thread's context during the turn, so recalled memory may be gone from it. */
    compacted: v.optional(v.boolean()),
    media: v.optional(v.array(v.object({
      /** Uploaded to Convex storage, or left where it is on the runner's machine. */
      storageId: v.optional(v.id("_storage")),
      localPath: v.optional(v.string()),
      size: v.optional(v.number()),
      fileName: v.string(),
      contentType: v.string(),
    }))),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const job = await ctx.db.get(args.id);
    if (!job || job.runnerId !== runner._id || job.status !== "running") return null;
    // Stop owns the terminal outcome even if the engine races it with a success/error.
    await ctx.runMutation(internal.approvals.cancelForTurn, { turnId: job._id, finished: !job.stopRequested && !args.stopped && !args.error });
    if (job.stopRequested) { args.stopped = true; args.error = undefined; args.errorCode = undefined; }
    const finishedAt = Date.now();
    // share_file may already have attached files to this turn.
    let mediaKey = job.mediaKey;
    const shared = job.mediaKey
      ? await ctx.db.query("chatAttachments")
        .withIndex("by_message", (q) => q.eq("conversationId", job.conversationId).eq("messageKey", job.mediaKey!))
        .collect()
      : [];
    // A resumed native session can replay tool images even after their files disappear.
    if (shared.some(file => file.screenshot && !file.screenshot.kept)) await forgetScreenSession(ctx, job);
    for (const item of args.media ?? []) {
      const stored = item.storageId ? await ctx.storage.getMetadata(item.storageId) : null;
      const local = item.localPath && ABSOLUTE_PATH.test(item.localPath) ? item.localPath : undefined;
      if (!stored && !local) continue;
      if (local && shared.some(existing => (existing.removedAt && existing.originPath === local)
        || (existing.screenshot && !existing.screenshot.kept && existing.localPath === local))) {
        if (item.storageId && !await ctx.db.query("chatAttachments").withIndex("by_storage", q => q.eq("storageId", item.storageId)).first()
          && !await ctx.db.query("library").withIndex("by_storage", q => q.eq("storageId", item.storageId)).first()) await ctx.storage.delete(item.storageId);
        continue;
      }
      mediaKey = `codex-${job._id}`;
      // The stored copy is reachable even when the runner is on another computer.
      const row = stored && local ? shared.find((existing) => existing.localPath === local && !existing.storageId) : undefined;
      if (row) {
        await indexInLibrary(ctx, row._id);
        const linked = await ctx.db.get(row._id);
        await ctx.db.patch(row._id, { storageId: item.storageId, localPath: undefined, size: stored!.size });
        if (linked?.libraryId) await ctx.db.patch(linked.libraryId, { storageId: item.storageId, localPath: job.runnerId === await localRunnerId(ctx) ? local : undefined, size: stored!.size });
        await indexInLibrary(ctx, row._id);
        continue;
      }
      // What the turn made (a generated image), in the Library as Perry's (library.ts).
      await indexInLibrary(ctx, await ctx.db.insert("chatAttachments", {
        conversationId: job.conversationId,
        messageKey: mediaKey,
        ...(stored ? { storageId: item.storageId } : { localPath: local }),
        fileName: item.fileName.slice(0, 200),
        contentType: item.contentType || stored?.contentType || "application/octet-stream",
        size: stored?.size ?? item.size ?? 0,
        createdAt: Date.now(),
      }), { how: "generated" });
    }
    const failureCode = args.error || args.errorCode ? turnErrorCode(args) : undefined;
    const cleanError = args.error || args.errorCode ? hide(args.error || turnErrorDetail(undefined), await savedValues(ctx)).slice(0, 2000) : undefined;
    // The engine no longer has the session this turn resumed (a runner from before it starts a new one itself,
    // runner/engines/claude.ts): the chat lets it go, so its next turn starts one with the chat so far instead of
    // asking for the missing one again and again.
    if (args.error && SESSION_GONE.test(args.error) && job.sessionCursor) {
      const chat = await ctx.db.get(job.conversationId);
      if (chat && job.engine && resumeOf(chat, job.engine)?.cursor === job.sessionCursor) await ctx.db.patch(chat._id, FORGET_SESSION);
    }
    // A limit can interrupt progress. Retain streamed text for the next engine's handoff too.
    const progress = args.response?.trim() ? args.response : await streamBody(ctx, job);
    if (await retryable(ctx, job, { error: cleanError, errorCode: failureCode, response: progress, stopped: args.stopped, media: args.media?.length })) {
      await settleRunSpans(ctx, job.runId, finishedAt, "failed");
      await ctx.db.patch(job._id, { status: "error", error: cleanError, errorCode: failureCode, response: progress ? hide(progress, await savedValues(ctx)).slice(0, 100_000) : undefined, model: args.model, finishedAt, retrying: true });
      for (const steer of await pendingSteersOf(ctx, job._id)) await queueSteer(ctx, steer, { error: "The reply was refused before this message could join it." });
      await ctx.scheduler.runAfter(0, internal.routing.retryTurn, { id: job._id });
      // Actions are at most once: a restart can lose the routing action. Use
      // the existing sweep and an exact chat target so history volume cannot
      // hide this retry after its ten-minute ownership grace.
      await ctx.scheduler.runAfter(FINALIZE_LEASE_MS, internal.recovery.sweep, { only: job.conversationId });
      return null;
    }
    // The memories the reply relied on, named on its last line: kept, and the line taken off.
    // A turn that broke off (the runner restarting) keeps what it had streamed, as recovery.sweep does.
    const interrupted = Boolean(cleanError || args.stopped) && !args.response?.trim();
    const conversation = await ctx.db.get(job.conversationId);
    let retained = interrupted ? progress?.trim() ? progress : await previousResponse(ctx, job) ?? args.response : args.response;
    // Answer first, then the saves (assistant.ts): an engine that ends on its saves with nothing, or NO_REPLY, already answered.
    if (!cleanError && !args.stopped && !job.checkpoint && !job.flush && job.kind !== "compact" && !job.guest && !job.reactionEvent && !conversation?.contactId
      && (!retained?.trim() || retained.trim() === REACTION_ONLY)) retained = await answerBeforeBookkeeping(ctx, job.runId) ?? retained;
    const cited = citedMemories(retained);
    const reactionOnly = !cleanError && !args.stopped && !mediaKey && !conversation?.jobId && !conversation?.taskId
      && !job.flush && !job.checkpoint && job.kind !== "compact"
      && cited.text?.trim() === REACTION_ONLY;
    if (cited.text?.trim() === REACTION_ONLY) cited.text = undefined;
    // Finished with nothing to show is not a reply: the chat says so, instead of keeping the owner's message alone.
    const silent = !args.error && !args.stopped && !job.checkpoint && !job.flush && job.kind !== "compact"
      && !cited.text?.trim() && !mediaKey && !reactionOnly;
    const error = cleanError ?? (silent ? EMPTY_REPLY : undefined);
    const errorCode = error ? failureCode ?? (silent ? "empty_reply" : "engine_failed") : undefined;
    await settleRunSpans(ctx, job.runId, finishedAt, args.stopped ? "stopped" : error ? "failed" : "ended");
    const named = cited.ids.map((raw) => ctx.db.normalizeId("memories", raw)).filter((id): id is Id<"memories"> => Boolean(id));
    const memoryIds = [...new Set(named)];
    const kept = (await Promise.all(memoryIds.map((id) => ctx.db.get(id)))).flatMap((memory) => memory ? [memory._id] : []);
    // Cited: used, and back from the archive if it was there (archive.ts).
    if (kept.length) await markUsed(ctx, kept, { revive: true });
    await ctx.db.patch(job._id, {
      mediaKey,
      status: error ? "error" : "done",
      ...(args.stopped ? { stopped: true } : {}),
      ...(kept.length ? { memoryIds: kept } : {}),
      response: cited.text?.slice(0, 100_000),
      ...(reactionOnly ? { reactionOnly: true } : {}),
      // Perry's own acknowledgement, unless the engine reacted otherwise: done when the turn succeeded, gone when not.
      ...(job.webReaction === ACK ? { webReaction: error || args.stopped ? undefined : DONE } : {}),
      error: error?.slice(0, 2000),
      errorCode,
      model: args.model,
      finishedAt,
    });
    // The chat's Codex thread has now seen this turn's recalled memory and what it was told of its project, unless
    // compaction summarised them away; either way the next turn knows what to send.
    if ((args.compacted || !args.error) && await ctx.db.get(job.conversationId)) {
      // Compacted, the thread starts filling afresh, and the next time it is nearly full is worth a checkpoint again.
      await ctx.db.patch(job.conversationId, {
        // Kept only for the session the turn ran in, if it was the one it was prepared for (lib/told.ts).
        recallDigest: args.compacted ? undefined : keptDigest(job.recallDigest, job.sessionCursor),
        projectDigest: args.compacted ? undefined : job.projectDigest,
        ...(args.compacted ? { checkpointedAt: undefined, contextFill: undefined } : {}),
      });
    }
    // Messages the turn ended before taking are answered next, in the same transaction.
    for (const steer of await pendingSteersOf(ctx, job._id)) await queueSteer(ctx, steer, { error: "The reply finished before this message could join it." });
    await ctx.scheduler.runAfter(0, internal.codex.finalizeTurn, { id: job._id });
    return null;
  },
});

/** The refused turn, again, on the engine chosen: the same run goes on, and the refused turn is done with quietly. */
export const retryOn = internalMutation({
  args: { id: v.id("codexTurns"), route: vRoute, history: v.optional(v.string()), afterReset: v.optional(v.boolean()) },
  returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => {
    const turn = await ctx.db.get(args.id);
    const conversation = turn ? await ctx.db.get(turn.conversationId) : null;
    if (!turn || !conversation || turn.status !== "error" || !turn.retrying || turn.finalizedAt !== undefined) return false;
    // Enforce the deadline here too: a resumed routing action may reach this
    // mutation before an overdue recovery callback gets its turn.
    const afterReset = args.afterReset === true && turn.waiting !== undefined && turn.waiting.until <= Date.now() && args.route.engine === turn.engine;
    if (args.afterReset && !afterReset) return false;
    if (!afterReset && Date.now() - (turn.finishedAt ?? turn.createdAt) >= FINALIZE_LEASE_MS) return false;
    // Delivery ownership never returns to execution, even after a crashed
    // finalizer's lease expires. Only finalization may retry its own work.
    if (turn.finalizingAt !== undefined || turn.reportedAt !== undefined
      || turn.savedAt !== undefined || turn.deliveredAt !== undefined) return false;
    const run = await ctx.db.get(turn.runId);
    if (!run || run.status !== "running") return false;
    // Paused, it is not tried again: the refusal stands.
    if (await pausedAt(ctx) || turn.stopRequested) return false;
    if (!await retryable(ctx, turn, { error: turn.error, errorCode: turn.errorCode, response: turn.response }, afterReset)) return false;
    if (afterReset && await resetWaitFor(ctx, args.route.engine)) return false;
    const attempts = await ctx.db.query("codexTurns").withIndex("by_run", q => q.eq("runId", turn.runId)).take(ENGINES.length + 4);
    if (!afterReset && attempts.some(attempt => attempt.engine === args.route.engine)) return false;
    const handoff = await handoffHistory(ctx, turn, args.history);
    // A retry is another durable queued turn; a full chat keeps the original
    // failure and follows its existing finalization path. Do not move the chat.
    if (await waitingCount(ctx, conversation, { turnId: turn._id }) >= MAX_QUEUED_PER_CHAT) return false;
    const engine = args.route.engine;
    // Find an eligible runner before changing the chat. A sign-out since the
    // routing query must leave the original engine and session intact.
    const runnerId = await pickRunner(ctx, conversation, engine);
    if (!runnerId) return false;
    await moveChat(ctx, conversation, { engine, ...(args.route.model ? { model: args.route.model } : {}) }, args.route.movedFrom ? { from: args.route.movedFrom.engine, why: args.route.movedFrom.why } : undefined);
    await ctx.db.insert("codexTurns", {
      engine,
      runnerId,
      conversationId: turn.conversationId,
      runId: turn.runId,
      prompt: turn.prompt,
      ...(handoff.history ? { history: handoff.history } : {}),
      instructions: handoff.progressed && !turn.instructions.includes(HANDOFF_INSTRUCTIONS) ? turn.instructions + HANDOFF_INSTRUCTIONS : turn.instructions,
      recalled: turn.recalled,
      recallDigest: turn.recallDigest,
      projectDigest: turn.projectDigest,
      ...(turn.outsideAt !== undefined ? { outsideAt: turn.outsideAt } : {}),
      ...(turn.hidden ? { hidden: true } : {}),
      ...(turn.guest ? { guest: true } : {}),
      ...(turn.guestMessage ? { guestMessage: turn.guestMessage } : {}),
      ...(turn.preparation ? { preparation: true } : {}),
      requestedModel: args.route.model,
      requestedEffort: args.route.effort,
      access: turn.access,
      attachments: turn.attachments,
      retryOf: turn._id,
      ...((turn.resetResumes ?? 0) + Number(afterReset) ? { resetResumes: (turn.resetResumes ?? 0) + Number(afterReset) } : {}),
      status: "queued",
      createdAt: afterReset ? turn.createdAt : Date.now(),
      ...(afterReset && turn.queueOrder !== undefined ? { queueOrder: turn.queueOrder } : {}),
      ...(afterReset ? { lastHeartbeatAt: Date.now() } : {}),
    });
    // Done with, and not finalized: the retry's own finalize saves the chat's messages and ends the run.
    // Its inputs were copied to the retry just above.
    await ctx.db.patch(turn._id, { retrying: undefined, waiting: undefined, finalizedAt: Date.now(), ...clearedInputs(Date.now()) });
    const tried = attempts.sort((a, b) => a.createdAt - b.createdAt).flatMap(attempt => attempt.engine ? [ENGINE_LABELS[attempt.engine]] : []);
    const route = { ...args.route, why: `${args.route.why.slice(0, 650)}${afterReset ? " Resumed on the selected engine after its usage reset." : ""}${handoff.progressed ? " Continued with recorded progress." : ""} Attempted engines: ${[...tried, ENGINE_LABELS[engine]].join(" → ")}.`, retried: true };
    await ctx.db.patch(turn.runId, { route });
    if (conversation.jobId && await ctx.db.get(conversation.jobId)) await ctx.db.patch(conversation.jobId, { route });
    if (conversation.taskId && await ctx.db.get(conversation.taskId)) await ctx.db.patch(conversation.taskId, { route });
    return true;
  },
});

export async function forgetScreenSession(ctx: MutationCtx, turn: Doc<"codexTurns">) {
  const chat = await ctx.db.get(turn.conversationId);
  if (chat && turn.sessionCursor && resumeOf(chat, turn.engine)?.cursor === turn.sessionCursor) {
    await ctx.db.patch(chat._id, { ...FORGET_SESSION, recallDigest: undefined, projectDigest: undefined, contextFill: undefined, contextWindow: undefined });
  }
}

const vTurnFile = v.object({
  delivery: v.optional(vFileDelivery),
  storageId: v.optional(v.id("_storage")),
  localPath: v.optional(v.string()),
  fileName: v.string(),
  contentType: v.string(),
  size: v.number(),
});
type TurnFile = typeof vTurnFile.type;

/** The files a Codex turn produced or shared, in the order they came. */
export const turnFiles = internalQuery({
  args: { conversationId: v.id("conversations"), messageKey: v.string() },
  returns: v.array(vTurnFile),
  handler: async (ctx, args) => {
    const rows = await ctx.db.query("chatAttachments")
      .withIndex("by_message", (q) => q.eq("conversationId", args.conversationId).eq("messageKey", args.messageKey))
      .collect();
    // A file deleted from the Library is not sent.
    return await Promise.all(rows.filter((row) => !row.removedAt && (!row.screenshot || row.screenshot.kept)).map(async (row) => ({
      storageId: row.storageId, localPath: !row.storageId && row.localPath && await isLocalAttachment(ctx, row) ? row.localPath : undefined,
      fileName: row.fileName, contentType: row.contentType, size: row.size, delivery: row.delivery,
    })));
  },
});

/**
 * Files share_file attached to a running turn that are still only on the
 * owner's machine. For a Telegram chat the runner uploads them, since
 * Telegram needs the bytes.
 */
export const sharedFiles = query({
  args: { token: v.string(), id: v.id("codexTurns") },
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const job = await ctx.db.get(args.id);
    if (!job || job.runnerId !== runner._id || job.status !== "running" || !job.mediaKey) return [];
    const rows = await ctx.db.query("chatAttachments")
      .withIndex("by_message", (q) => q.eq("conversationId", job.conversationId).eq("messageKey", job.mediaKey!))
      .collect();
    return rows.filter((row) => row.localPath && !row.storageId && (!row.screenshot || row.screenshot.kept))
      .map((row) => ({ localPath: row.localPath!, fileName: row.fileName, contentType: row.contentType }));
  },
});

/**
 * Send a finished reply and its files to Telegram. A reply short enough to be
 * a caption rides on the first file and takes the place of the streamed draft;
 * a longer one goes first, as text, with the files after it. A file too big to
 * upload, or one that never left the owner's machine, is named with where it is.
 */
async function deliverToTelegram(
  ctx: ActionCtx, token: string | null, chatId: string, text: string, draftId: number | undefined, files: TurnFile[],
): Promise<void> {
  text = withoutVisuals(text);
  const onSent = async (id: number, body: string) => { await ctx.runMutation(internal.reactions.record, { channel: "telegram", externalId: chatId, messageId: String(id), text: body, isPerry: true }); };
  const send = async (file: TurnFile, caption?: string) => {
    if (!file.storageId) {
      await sendMessage(token, chatId, file.localPath
        ? `${file.fileName} is on your computer at ${file.localPath}; it could not be uploaded.`
        : `${file.fileName} could not be sent. Its source machine must upload a copy before it can be sent.`);
      return;
    }
    if (file.size > UPLOAD_LIMIT) {
      await sendMessage(token, chatId, `${file.fileName} is too big to send on Telegram${file.localPath ? `; it is on your computer at ${file.localPath}` : ""}.`);
      return;
    }
    const blob = await ctx.storage.get(file.storageId);
    if (!blob) throw new Error(`${file.fileName} is gone from storage.`);
    await sendFile(token, chatId, { blob, fileName: file.fileName, contentType: file.contentType, caption });
  };

  // Adapted from vercel/eve (Apache-2.0): packages/eve/src/public/channels/slack/api.ts
  const first = files.find((file) => file.storageId && file.size <= UPLOAD_LIMIT);
  let captioned = false;
  if (first && text && text.length <= CAPTION_LIMIT) {
    try {
      await send(first, text);
      captioned = true;
    } catch (error) {
      console.error(`Could not send ${first.fileName} with its caption: ${String(error)}`);
    }
  }
  if (captioned) {
    if (draftId) await deleteMessage(token, chatId, draftId);
  } else if (draftId) {
    await finishDraft(token, chatId, draftId, text || "Done.", onSent);
  } else if (text) {
    await sendMessage(token, chatId, text, { markdown: true, onSent });
  }
  for (const file of files) {
    if (captioned && file === first) continue;
    await send(file).catch(async (error) => {
      console.error(`Could not send ${file.fileName}: ${String(error)}`);
      await sendMessage(token, chatId, `Could not send ${file.fileName}.`);
    });
  }
}

/** Perry's own steps: saving, reacting, tracking, and finding those tools. Nothing the owner asked for is done by them. */
const BOOKKEEPING = new Set(["remember", "forget", "brain_write", "react_to_message", "start_task", "set_plan", "finish_task", "ToolSearch"]);

/** The text the turn's own loop wrote last, when only bookkeeping steps came after it: the answer the saves followed. */
async function answerBeforeBookkeeping(ctx: Pick<QueryCtx, "db">, runId: Id<"runs">): Promise<string | undefined> {
  const spans = (await ctx.db.query("runSpans").withIndex("by_run", (q) => q.eq("runId", runId)).collect())
    .filter((span) => !span.agent).sort((a, b) => a.startedAt - b.startedAt);
  for (const span of spans.reverse()) {
    if (span.kind === "reasoning" || span.kind === "plan") continue;
    if (span.kind !== "commentary") { if (BOOKKEEPING.has(span.name)) continue; return undefined; }
    const text = span.output?.trim();
    if (text && !text.startsWith(REACTION_ONLY)) return text;
  }
  return undefined;
}

/** A continuation that failed silently still has the earlier attempt's progress. */
async function previousResponse(ctx: Pick<QueryCtx, "db">, turn: Doc<"codexTurns">): Promise<string | undefined> {
  if (!turn.retryOf) return undefined;
  return (await ctx.db.query("codexTurns").withIndex("by_run", q => q.eq("runId", turn.runId)).order("desc").take(ENGINES.length + 4))
    .find(attempt => attempt._id !== turn._id && attempt.response?.trim())?.response;
}

export const getTurn = internalQuery({
  args: { id: v.id("codexTurns") },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.id);
    if (!job) return null;
    const conversation = await ctx.db.get(job.conversationId);
    // The messages that joined the turn, in the order Codex took them.
    const steers = (await ctx.db.query("codexSteers")
      .withIndex("by_turn_status", (q) => q.eq("turnId", job._id).eq("status", "applied"))
      .collect()).sort((a, b) => (a.appliedAt ?? 0) - (b.appliedAt ?? 0));
    const partial = await streamBody(ctx, job);
    const stream = await streamState(ctx, job._id);
    // A saved login typed into the chat, or read back into the reply, is not kept or delivered.
    const values = await savedValues(ctx);
    const clean = (text: string) => hide(text, values);
    const response = (job.error || job.stopped) && !job.response?.trim() ? await previousResponse(ctx, job) ?? job.response : job.response;
    return {
      job: {
        ...job,
        prompt: clean(job.prompt),
        ...(response !== undefined ? { response: clean(response) } : {}),
        ...(partial !== undefined ? { partial: clean(partial) } : {}),
        ...(stream?.telegramMessageId !== undefined ? { telegramMessageId: stream.telegramMessageId } : {}),
        ...(job.error !== undefined ? { error: clean(job.error) } : {}),
      },
      conversation,
      steers: steers.filter(steer => !steer.hidden).map((steer) => clean(steer.prompt)),
    };
  },
});

/** What the run of a turn the owner stopped ends with; the chat's fold says "You stopped after…" for it (dashboard.getChatRuns). */
export const STOPPED = "Stopped before it finished.";

/** A reply that took longer than this is worth a notification; and how long a page open on the chat has to say it saw it. */
const SLOW_REPLY_MS = 20_000;
const SEEN_GRACE_MS = 5_000;

export const markFinalized = internalMutation({
  args: { id: v.id("codexTurns") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.id);
    if (!job || job.finalizedAt !== undefined || job.retrying || (job.status !== "done" && job.status !== "error")) return null;
    const finishedAt = job.finishedAt ?? Date.now();
    await ctx.db.patch(job._id, { finalizedAt: Date.now(), ...clearedInputs(Date.now()) });
    // Terminal response and delivery steps are durable now; drop the temporary
    // body and Telegram bookkeeping rather than retain a second reply copy.
    await deleteStream(ctx, job._id);
    // Each message that joined the turn has its own run, and ends with it.
    const steers = await ctx.db.query("codexSteers")
      .withIndex("by_turn_status", (q) => q.eq("turnId", job._id).eq("status", "applied"))
      .collect();
    for (const runId of [job.runId, ...steers.map((steer) => steer.runId)]) {
      await settleRunSpans(ctx, runId, finishedAt, job.stopped ? "stopped" : job.status === "error" ? "failed" : "ended");
      // What the run did, said once now, so the chat's fold reads it without reading every step (dashboard.getChatRuns).
      const summary = summarize(await ctx.db.query("runSpans").withIndex("by_run", (q) => q.eq("runId", runId)).collect(), { sentence: true });
      await ctx.db.patch(runId, {
        status: job.status === "done" && !job.stopped ? "ok" : "error",
        model: job.model ?? runLabel(undefined, undefined, undefined, job.engine),
        error: job.error ? hide(job.error, await savedValues(ctx)) : job.stopped ? STOPPED : undefined,
        ...(summary ? { summary } : {}),
        errorCode: job.error ? turnErrorCode(job) : undefined,
        finishedAt,
      });
    }
    for (const runId of [job.runId, ...steers.map(steer => steer.runId)]) {
      await settleHandoffs(ctx, runId, job.status === "done" && !job.stopped && Boolean(job.response?.trim()));
    }
    // A compaction is not a message: the chat was never marked busy for it.
    // A checkpoint is not a message either: the web chat never counted it as one it sent.
    const conversation = job.kind === "compact" || job.checkpoint ? null : await ctx.db.get(job.conversationId);
    const now = Date.now();
    if (conversation) await ctx.db.patch(conversation._id, {
      lastMessageAt: now,
      pendingTurns: conversation.channel === "web" ? Math.max(0, (conversation.pendingTurns ?? 0) - 1 - steers.length) : conversation.pendingTurns,
    });
    // Its agent settled the chat during this reply (settle_chat): it settles now, if the reply ended well and nothing waits.
    if (conversation?.settleAtTurnEnd) await settleAfterTurn(ctx, conversation._id, job);
    await settleTrackedTasks(ctx, job._id);
    // A phone's Live Activity for this reply says how it ended, once (liveActivity.ts). Not for a turn that is no message of the owner's.
    if (conversation && !job.flush && !job.hidden && !job.reactionOnly) {
      await touchActivity(ctx, job.conversationId, async () => job.stopped ? { state: "stopped", step: "Stopped" }
        : job.error ? { state: "failed", step: lineOf(hide(job.error, await savedValues(ctx))) || "Something went wrong" }
          : { state: "done", step: lineOf(hide(job.response ?? "", await savedValues(ctx))) });
    }
    // A slow reply in a web chat may be one the owner stopped watching: pushed to their phone unless a page has
    // shown it a moment later (C11, notify.app). Other chats already reach them, or are not theirs.
    if (conversation?.channel === "web" && !conversation.jobId && !conversation.taskId && !conversation.contactId
      && !job.flush && !job.hidden && !job.stopped && !job.reactionOnly
      && finishedAt - ((await ctx.db.get(job.runId))?.startedAt ?? job.createdAt) > SLOW_REPLY_MS) {
      await ctx.scheduler.runAfter(SEEN_GRACE_MS, internal.notify.app, { kind: "reply", id: conversation._id, askedAt: now });
    }
    // Finish the task in the same transaction: a retry cannot slip between finalization and its task callback.
    if (conversation?.taskId && !job.flush && !job.reactionOnly) {
      const result = await completionResult(ctx, job);
      await ctx.runMutation(internal.tasks.afterTurn, {
        id: conversation.taskId, turnId: job._id, ...(job.stopped ? { error: job.error ?? STOPPED } : job.error && turnErrorCode(job) !== "empty_reply" ? { error: job.error } : {}),
        ...(result ? { response: result.text, resultAvailable: result.available } : {}),
      });
    }
    return null;
  },
});

/**
 * Start finalizing, unless another finalize of this turn started within the
 * lease: delivering files can take minutes (uploads, rate limits), and a
 * second finalize beside it would send them again.
 */
export const beginFinalize = internalMutation({
  args: { id: v.id("codexTurns") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.id);
    if (!job || job.finalizedAt !== undefined || job.retrying || (job.status !== "done" && job.status !== "error")) return false;
    if (job.finalizingAt && job.finalizingAt > Date.now() - FINALIZE_LEASE_MS) return false;
    await ctx.db.patch(args.id, { finalizingAt: Date.now() });
    return true;
  },
});

/** Long enough for a finalize with slow uploads to finish; a crashed one is retried after it. */
export const FINALIZE_LEASE_MS = 10 * 60_000;

/**
 * What a turn lets go of once it is finalized: what it told its engine (instructions, history, recalled memory). Only
 * an unfinalized turn is ever read for them: the runner as it claims one, a retry (retryOn) or a steer (queue.ts,
 * tasks.ts) as it copies a queued or running one. They were ~95% of a turn's bytes, which every read of a chat's turns
 * parsed again (pingdotgg/t3code#29806, #8988). The prompt stays: it is the owner's own message.
 */
export const clearedInputs = (now: number) => ({ instructions: "", history: undefined, recalled: undefined, inputsClearedAt: now });

export const markStep = internalMutation({
  args: { id: v.id("codexTurns"), step: v.union(v.literal("reportedAt"), v.literal("savedAt"), v.literal("deliveredAt")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (await ctx.db.get(args.id)) await ctx.db.patch(args.id, { [args.step]: Date.now() });
    return null;
  },
});

/** A short note to a messaging chat, outside a reply: a command's outcome, or why something did not happen. */
async function tell(ctx: ActionCtx, conversation: { channel: "web" | "telegram" | "whatsapp"; externalId: string }, text: string) {
  if (conversation.channel === "telegram") {
    const token: string | null = await ctx.runQuery(internal.secrets.get, { name: "TELEGRAM_BOT_TOKEN" });
    await sendMessage(token, conversation.externalId, text);
  } else if (conversation.channel === "whatsapp") {
    await ctx.runMutation(internal.whatsapp.send, { to: conversation.externalId, text });
  }
}

/** What a turn that finished with no text and no files is shown as. */
const EMPTY_REPLY = "The engine finished without writing a reply. Send the message again, or ask what it got done.";

export const finalizeTurn = internalAction({
  args: { id: v.id("codexTurns") },
  returns: v.null(),
  handler: async (ctx, args) => deliverTurnInOrder(args.id, async () => {
    const result: {
      job: { runId: Id<"runs">; errorCode?: import("../lib/turn-errors").TurnErrorCode; kind?: "compact"; checkpoint?: boolean; prompt: string; response?: string; reactionOnly?: boolean; webReaction?: string; error?: string; status: string; model?: string; finalizedAt?: number; mediaKey?: string; memoryIds?: Id<"memories">[]; telegramMessageId?: number; stopped?: boolean; flush?: boolean; hidden?: boolean; stateless?: boolean; reportedAt?: number; savedAt?: number; deliveredAt?: number };
      conversation: { _id: Id<"conversations">; threadId: string; channel: "web" | "telegram" | "whatsapp"; externalId: string; title?: string; jobId?: Id<"jobs">; taskId?: Id<"tasks">; contactId?: Id<"contacts"> } | null;
      steers: string[];
    } | null = await ctx.runQuery(internal.codex.getTurn, args);
    if (!result || result.job.finalizedAt || !result.conversation) return null;
    if (!(await ctx.runMutation(internal.codex.beginFinalize, args))) return null;
    const { job, conversation, steers } = result;
    // A stopped turn keeps whatever it had written, marked as stopped.
    const reply = job.stopped && conversation.channel !== "web" ? `${job.response ?? ""}\n\n_Stopped._`.trim() : job.response;
    // Each step is recorded once done, so recovery can retry this safely (see recovery.ts).
    const done = (step: "reportedAt" | "savedAt" | "deliveredAt") => ctx.runMutation(internal.codex.markStep, { id: args.id, step });
    const tellHere = async (text: string) => {
      if (conversation.channel === "whatsapp") await ctx.runMutation(internal.whatsapp.queueTurn, { turnId: args.id, to: conversation.externalId, text, files: [] });
      else { await tell(ctx, conversation, text); await done("deliveredAt"); }
    };
    const userId = conversation.channel === "web" ? "web:dashboard" : `${conversation.channel}:${conversation.externalId}`;
    // A memory checkpoint leaves nothing in the chat, whatever came of it.
    if (job.checkpoint) {
      await ctx.runMutation(internal.codex.markFinalized, args);
      return null;
    }
    // The flush before /reset leaves nothing in the chat: finishing it, even
    // with an error, starts the chat afresh ("saved" here), and only a failure
    // is worth telling a Telegram chat about.
    if (job.flush) {
      if (!job.savedAt) {
        const threadId = await createThread(ctx, { userId, title: conversation.title });
        await ctx.runMutation(internal.conversations.clearThread, { id: conversation._id, threadId });
        await done("savedAt");
      }
      if (conversation.channel !== "web" && job.error && !job.deliveredAt) {
        await tellHere(`Fresh start, but this chat was not summarised into memory first: ${job.error}`);
      }
      await ctx.runMutation(internal.codex.markFinalized, args);
      return null;
    }
    // A compaction leaves the chat as it was. The web chat watches it finish;
    // Telegram is told, like any command.
    if (job.kind === "compact") {
      if (conversation.channel !== "web" && !job.deliveredAt) {
        await tellHere( job.error ? `Could not compact: ${job.error}` : COMPACTED);
      }
      await ctx.runMutation(internal.codex.markFinalized, args);
      return null;
    }
    if (conversation.jobId) {
      const offline = Boolean(job.error && job.errorCode === "offline" && job.stateless);
      if (!job.reportedAt) {
        // A run stopped part-way (/stop, Pause Perry) has no result to send; what it wrote stays in its chat.
        await ctx.runMutation(internal.jobs.finished, job.stopped && !job.error
          ? { id: conversation.jobId, error: "Stopped before it finished." }
          : { id: conversation.jobId, result: job.response, error: job.error, turnId: args.id, ...(offline ? { offline: true } : {}) });
        await done("reportedAt");
      }
      // Perry's own upkeep whose computer went away leaves nothing in its chat either: it runs again at its next time (jobs.finished).
      if (offline) {
        await ctx.runMutation(internal.codex.markFinalized, args);
        return null;
      }
      // A job with nothing to say leaves no trace in its chat.
      if (!job.error && job.response?.trim() === QUIET && !job.mediaKey) {
        await ctx.runMutation(internal.codex.markFinalized, args);
        return null;
      }
    }
    // A failed turn keeps the owner's message; the error shows on the run and, on Telegram, as a reply.
    // Messages that joined the reply come after the one that started it, and before the reply.
    // A hidden prompt (the greeting after the welcome page) is not the owner's, so only what they sent is kept.
    // Nearly full, the thread is about to be compacted by Codex: first, what matters goes to memory.
    await ctx.scheduler.runAfter(0, internal.brain.checkpointIfFull, { id: conversation._id });
    const prompts = job.hidden ? steers : [job.prompt, ...steers];
    const answered = Boolean(reply || job.mediaKey);
    if (!job.savedAt) await saveMessages(ctx, {
      runId: job.runId,
      threadId: conversation.threadId,
      userId,
      order: "next",
      messages: [
        ...prompts.map((content, index) => ({ role: "user" as const, content, ...(index === 0 && !job.hidden && job.webReaction ? { perryReaction: job.webReaction } : {}) })),
        ...(answered
          ? [{ role: "assistant" as const, content: `${reply ?? ""}${job.memoryIds?.length ? `\n\n<!-- memories: ${job.memoryIds.join(",")} -->` : ""}${job.mediaKey ? `\n\n<!-- attachments: ${job.mediaKey} -->` : ""}`.trim() }]
          : []),
      ],
    }).then(() => done("savedAt"));
    // Perry's own acknowledgement on the phone (claimTurn), unless the engine reacted otherwise: done, or gone when the turn failed.
    const settle = async () => {
      if (conversation.channel === "web" || conversation.contactId || conversation.jobId || conversation.taskId || job.hidden) return;
      const result = await ctx.runAction(internal.reactions.react, { turnId: args.id, emoji: job.error || job.stopped ? "" : DONE, settle: true })
        .catch((error: unknown) => ({ status: "failed", error: String(error) }));
      // Failed is also what an acknowledgement the engine replaced says; only a thrown error is worth a line.
      if (result.status === "failed" && result.error && !result.error.startsWith("No matching message")) console.error(`Could not settle the acknowledgement: ${result.error}`);
    };
    if (job.reactionOnly) {
      await settle();
      if (conversation.channel === "telegram" && job.telegramMessageId) {
        const token: string | null = await ctx.runQuery(internal.secrets.get, { name: "TELEGRAM_BOT_TOKEN" });
        await deleteMessage(token, conversation.externalId, job.telegramMessageId);
      }
      await done("deliveredAt");
      await ctx.runMutation(internal.codex.markFinalized, args);
      return null;
    }
    // Someone else hears only what Perry said: never what broke, never "No reply came back", and nothing at all when
    // Perry chose to stay quiet (a group message that was not for it).
    const guest = Boolean(conversation.contactId);
    const guestAnswer = (job.error ? job.response ?? "" : reply ?? "").trim();
    if (conversation.channel === "telegram" && !job.deliveredAt && guest) {
      const token: string | null = await ctx.runQuery(internal.secrets.get, { name: "TELEGRAM_BOT_TOKEN" });
      if (guestAnswer) await deliverToTelegram(ctx, token, conversation.externalId, guestAnswer, job.telegramMessageId, []).catch((error) => console.error(`Could not deliver a reply: ${String(error)}`));
      await done("deliveredAt");
    }
    if (conversation.channel === "whatsapp" && !job.deliveredAt && guest) {
      if (guestAnswer) await ctx.runMutation(internal.whatsapp.queueTurn, { turnId: args.id, to: conversation.externalId, text: guestAnswer, files: [] });
      else await done("deliveredAt");
    }
    if (conversation.channel === "telegram" && !job.deliveredAt && !guest) {
      const token: string | null = await ctx.runQuery(internal.secrets.get, { name: "TELEGRAM_BOT_TOKEN" });
      const files: TurnFile[] = job.mediaKey
        ? await ctx.runQuery(internal.codex.turnFiles, { conversationId: conversation._id, messageKey: job.mediaKey })
        : [];
      try {
        const answer = job.error
          ? `${job.response ? `${job.response}\n\n` : ""}${turnErrorText(job)}`
          : reply || (files.length ? "" : "No reply came back.");
        const text = answer;
        // A streamed reply lands in the message that showed it growing, unless a file carries it.
        await deliverToTelegram(ctx, token, conversation.externalId, text, job.telegramMessageId, files);
      }
      catch (error) { console.error(`Could not deliver Codex reply: ${String(error)}`); }
      // Marked even when sending failed part-way, so a retry never sends a reply twice.
      await done("deliveredAt");
    }
    // The final reply and files use the same durable outbox as progress updates.
    if (conversation.channel === "whatsapp" && !job.deliveredAt && !guest) {
      const files: TurnFile[] = job.mediaKey
        ? await ctx.runQuery(internal.codex.turnFiles, { conversationId: conversation._id, messageKey: job.mediaKey })
        : [];
      const answer = job.error
        ? `${job.response ? `${job.response}\n\n` : ""}${turnErrorText(job)}`
        : reply || (files.length ? "" : "No reply came back.");
      await ctx.runMutation(internal.whatsapp.queueTurn, { turnId: args.id, to: conversation.externalId, text: answer, files: files.map(file => ({ fileName: file.fileName, contentType: file.contentType, delivery: file.delivery, ...(file.storageId ? { storageId: file.storageId } : {}), ...(file.localPath ? { localPath: file.localPath } : {}) })) });
    }
    await settle();
    await ctx.runMutation(internal.codex.markFinalized, args);
    return null;
  }),
});

/**
 * Delete Codex turns whose chat is gone: one chat's, when it is being deleted,
 * or every orphan when called without a chat.
 */
export const pruneOrphans = internalMutation({
  args: { conversationId: v.optional(v.id("conversations")) },
  returns: v.number(),
  handler: async (ctx, args) => {
    const turns = args.conversationId
      ? await ctx.db.query("codexTurns").withIndex("by_conversation_status", (q) => q.eq("conversationId", args.conversationId!)).collect()
      : await ctx.db.query("codexTurns").collect();
    let deleted = 0;
    for (const turn of turns) {
      if (!args.conversationId && await ctx.db.get(turn.conversationId)) continue;
      const steers = await ctx.db.query("codexSteers").withIndex("by_turn_status", (q) => q.eq("turnId", turn._id)).collect();
      for (const steer of steers) await ctx.db.delete(steer._id);
      await deleteStream(ctx, turn._id);
      await ctx.db.delete(turn._id);
      deleted += 1;
    }
    return deleted;
  },
});

/** Whether any turn of a chat read something from outside (outsideAt): what a memory checkpoint of it saves is from outside too. */
async function readOutside(ctx: Pick<QueryCtx, "db">, conversationId: Id<"conversations">): Promise<boolean> {
  const turns = await ctx.db.query("codexTurns").withIndex("by_conversation_status", (q) => q.eq("conversationId", conversationId)).collect();
  return turns.some((turn) => turn.outsideAt !== undefined);
}

/**
 * Whether a turn is the owner's own message in one of their chats, read nothing from outside before it began. Not a
 * hidden hand-off, a reaction, a memory checkpoint, a job's, a task's or a guest's turn, nor one that came with files.
 */
function ownersMessage(turn: Doc<"codexTurns">, chat: Doc<"conversations">): boolean {
  return turn.outsideAt === undefined && !turn.hidden && !turn.guest && !turn.preparation && !turn.reactionEvent && !turn.webReaction
    && !turn.checkpoint && !turn.flush && turn.kind !== "compact" && !chat.contactId && !chat.jobId && !chat.taskId;
}

/** Background tasks of this chat waiting on the owner (a question, a result, a failure): what their message may answer (issue #351). */
async function answerable(ctx: Pick<QueryCtx, "db">, conversationId: Id<"conversations">): Promise<Id<"tasks">[]> {
  const blocked = await ctx.db.query("tasks").withIndex("by_status", (q) => q.eq("status", "blocked")).order("desc").take(200);
  const failed = await ctx.db.query("tasks").withIndex("by_status", (q) => q.eq("status", "failed")).order("desc").take(50);
  return [...blocked, ...failed].filter((task) => task.origin === conversationId).map((task) => task._id).slice(0, 50);
}

/** A task the owner's message started: queued in this turn before it read anything from outside (issue #351). */
export const bindOwnerTask = internalMutation({
  args: { turnId: v.id("codexTurns"), taskId: v.id("tasks") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const turn = await ctx.db.get(args.turnId);
    if (!turn?.ownerTasks || turn.outsideAt !== undefined || turn.status !== "running" || turn.ownerTasks.includes(args.taskId)) return null;
    if (turn.ownerTasks.length >= 50) return null;
    await ctx.db.patch(turn._id, { ownerTasks: [...turn.ownerTasks, args.taskId] });
    return null;
  },
});

/** Lower-cased, the same letters however they are encoded, one space between words; no quotes around it or full stop after. */
const plainWords = (text: string) => text.normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, " ").trim()
  .replace(/^["'“”‘’«»]+|["'“”‘’«»]+$/g, "").replace(/[.!?…]+$/, "").trim();

/**
 * Whether text is the owner's own words in this turn: one or more of their whole sentences, in order, from the message
 * that started it or one they added while it ran. Whole sentences, so a fragment cannot turn "don't delete the files"
 * into "delete the files".
 */
async function ownersWords(ctx: Pick<QueryCtx, "db">, turn: Doc<"codexTurns">, text: string): Promise<boolean> {
  const wanted = plainWords(text);
  if (!wanted) return false;
  const added = await ctx.db.query("codexSteers").withIndex("by_turn_status", (q) => q.eq("turnId", turn._id).eq("status", "applied")).collect();
  const messages = [turn.prompt.replace(ATTACHMENTS_MARKER, ""), ...added.filter((steer) => !steer.hidden && steer.outsideAt === undefined).map((steer) => steer.prompt)];
  return messages.some((message) => {
    const sentences = message.split(/(?<=[.!?…])\s+|\n+/).map(plainWords).filter(Boolean);
    for (let first = 0; first < sentences.length; first++) {
      for (let last = first; last < sentences.length; last++) {
        if (sentences.slice(first, last + 1).join(" ") === wanted) return true;
      }
    }
    return false;
  });
}

/**
 * After an outside read, whether steer_task or resume_task to this task waits for the owner, and why (null: it may go).
 * Only a task the owner's message started or answered (ownerTasks), and only with their own words or this turn's
 * files: nothing the turn read can choose the task or supply the instructions. What goes still carries the taint
 * (tasks.steerTask, tasks.resume). Sends, publishing, spending and other standing changes keep their own holds.
 */
export const heldHandOff = internalQuery({
  args: { turnId: v.id("codexTurns"), taskId: v.string(), text: v.optional(v.string()) },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, args): Promise<string | null> => {
    const turn = await ctx.db.get(args.turnId);
    if (turn && turn.outsideAt === undefined) return null;
    const taskId = ctx.db.normalizeId("tasks", args.taskId);
    if (!turn || !taskId || !turn.ownerTasks?.includes(taskId)) return HELD_FOR_OWNER("update or resume a background task the owner's message did not start or answer");
    if (args.text?.trim() && !await ownersWords(ctx, turn, args.text)) return HANDOFF_WORDS_HELD;
    return null;
  },
});

/** Who may use the MCP endpoint: a runner, while it has a Codex turn running. */
/** Record outside evidence for memory provenance and standing-instruction protections (mcp.ts). */
export const markOutside = internalMutation({
  args: { turnId: v.id("codexTurns") },
  // General rules need the first clean call. A finite owner selection is
  // checked separately and never clears provenance for other tools.
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const turn = await ctx.db.get(args.turnId);
    if (!turn || turn.outsideAt !== undefined) return false;
    await ctx.db.patch(turn._id, { outsideAt: Date.now() });
    return turn.ownerTasks !== undefined;
  },
});

/**
 * Standing changes retain outside provenance for the rest of this turn.
 * A separate owner turn starts fresh; a generic acknowledgement is not an approval.
 */
export const outwardAllowed = internalQuery({
  args: { turnId: v.id("codexTurns") },
  handler: async (ctx, args): Promise<boolean> => {
    const turn = await ctx.db.get(args.turnId);
    return Boolean(turn && turn.outsideAt === undefined);
  },
});

/** A stopped or paused chat cancels an in-flight internet read as well as its engine turn. */
export const internetMayRead = internalQuery({
  args: { turnId: v.id("codexTurns") },
  handler: async (ctx, args): Promise<boolean> => {
    const turn = await ctx.db.get(args.turnId);
    return Boolean(turn && turn.status === "running" && !turn.stopRequested && !turn.stopped && !await pausedAt(ctx));
  },
});

export const preparingMayRun = internalQuery({
  args: { turnId: v.id("codexTurns") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const turn = await ctx.db.get(args.turnId);
    return Boolean(turn?.preparing && turn.status === "queued" && !turn.stopRequested && !turn.stopped && !await pausedAt(ctx));
  },
});

/**
 * Which of the runner's running turns a call to Perry's tools belongs to. The
 * runner runs several chats' turns at once, so a call names its chat: Codex
 * sends its thread (and, from a subagent, its session) in every tool call, and
 * every engine's session sends the chat (X-Perry-Chat, runner/index.ts toolsFor).
 * The grant the turn was claimed with pins every call to that chat's turn
 * running on this runner: an engine session the runner keeps between a chat's
 * turns calls with the same chat and grant in each, and between them, or once
 * the chat is deleted or the computer removed, the grant reaches nothing. A
 * session named in the call (X-Perry-Session, Codex's thread) must be the
 * chat's. A runner from before chat grants names the turn (X-Perry-Turn)
 * instead. Native session/chat metadata can narrow that identity but can never
 * select a different turn.
 */
export const mcpAccess = internalQuery({
  args: { token: v.string(), threads: v.optional(v.array(v.string())), chat: v.optional(v.string()), turn: v.optional(v.string()), grant: v.optional(v.string()), session: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ turnId: Id<"codexTurns">; userId: string; threadId: string; fromJob: boolean; conversationId: Id<"conversations">; guest: boolean; initiativeTaskId?: Id<"tasks">; heartbeat?: boolean; preparation?: boolean; unknown?: true; speaking?: true; paused?: true; stopped?: true } | null> => {
    const runner = await authenticate(ctx, args.token).catch(() => null);
    if (!runner || !args.grant) return null;
    const grantId = args.turn ? ctx.db.normalizeId("codexTurns", args.turn) : null;
    const chatId = !args.turn && args.chat ? ctx.db.normalizeId("conversations", args.chat) : null;
    const granted = grantId ? await ctx.db.get(grantId)
      : chatId ? await ctx.db.query("codexTurns").withIndex("by_conversation_status", (q) => q.eq("conversationId", chatId).eq("status", "running")).first()
      : null;
    if (!granted || granted.runnerId !== runner._id || granted.status !== "running"
      || granted.mcpGrantHash !== createHash("sha256").update(args.grant).digest("hex")) return null;
    const job = granted;
    const conversation = await ctx.db.get(job.conversationId);
    if (!conversation) return null;
    const cursor = job.sessionCursor ?? resumeOf(conversation, job.engine)?.cursor;
    const unknown = args.chat !== undefined && args.chat !== conversation._id
      || Boolean(args.session && args.session !== cursor)
      || Boolean(args.threads?.length && (!cursor || !args.threads.includes(cursor)));
    const task = conversation.taskId ? await ctx.db.get(conversation.taskId) : null;
    const schedule = conversation.jobId ? await ctx.db.get(conversation.jobId) : null;
    const goalInactive = task?.initiative && task.goalId && (await ctx.db.get(task.goalId))?.status !== "active";
    return {
      ...(unknown ? { unknown: true as const } : {}),
      ...(liveSpeech(conversation).length ? { speaking: true as const } : {}),
      // Paused, a turn still winding down acts on nothing more (mcp.ts).
      ...(await pausedAt(ctx) ? { paused: true as const } : {}),
      ...(job.stopRequested || job.stopped || goalInactive ? { stopped: true as const } : {}),
      turnId: job._id,
      userId: conversation.channel === "web" ? "web:dashboard" : `${conversation.channel}:${conversation.externalId}`,
      threadId: conversation.threadId,
      fromJob: Boolean(conversation.jobId),
      ...(job.preparation ? { preparation: true } : {}),
      ...(job.preparation && task?.initiative ? { initiativeTaskId: task._id } : {}),
      ...(isHeartbeat(schedule) ? { heartbeat: true } : {}),
      conversationId: conversation._id,
      guest: Boolean(conversation.contactId),
    };
  },
});
