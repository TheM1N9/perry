import { streamBody } from "./lib/turn-stream";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { forgetScreenSession, clearedInputs, FINALIZE_LEASE_MS, pickRunner, queueSteer } from "./codex";
import { turnHealth } from "./lib/turn-health";
import { settleRunSpans } from "./lib/settle-traces";
import { settleHandoffs } from "./tasks";

/**
 * Durable turns. The runner keeps finished Codex results on disk and delivers
 * them after a restart; this sweep covers what can go wrong on the Convex side
 * and with a runner that never comes back, so no chat is left waiting forever:
 *
 * - a finished turn whose finalizing failed is finalized again (finalizeTurn
 *   records each step, so a retry never saves or sends anything twice);
 * - a queued turn whose runner stayed offline fails with a clear error;
 * - a running turn whose runner died and did not return fails the same way;
 * - a message sent into a reply that ended without taking it (the sweep
 *   failed that turn, say) is queued as a turn of its own;
 * - a chat still marked busy with no turn behind it is released, and its run
 *   is closed.
 */

const RETRY_FINALIZE_MS = 60_000;
const STUCK_CHAT_MS = 5 * 60_000;
/** Finalized turns from before inputs were let go at finalizing, cleared this many a sweep: a few MB of JSON at most. */
const CLEAR_BATCH = 40;

/**
 * Turns finalized before codex.markFinalized let go of their inputs: cleared a batch a sweep, oldest first, so an
 * install with thousands of them never waits on one long transaction. Each turn is seen here once, so the repair of
 * a legacy trace left running (a step of a run whose last attempt ended) happens once too, not every sweep.
 */
async function clearFinishedInputs(ctx: MutationCtx, now: number) {
  const finished = await ctx.db.query("codexTurns")
    .withIndex("by_inputs_cleared_finalized", (q) => q.eq("inputsClearedAt", undefined).gt("finalizedAt", 0))
    .take(CLEAR_BATCH);
  for (const turn of finished) {
    if (turn.status === "done" || turn.status === "error") {
      // Not an older attempt's: it would close the steps of the newer one that shares its run. by_run orders attempts.
      const latest = await ctx.db.query("codexTurns").withIndex("by_run", (q) => q.eq("runId", turn.runId)).order("desc").first();
      if (latest?._id === turn._id) await settleRunSpans(ctx, turn.runId, turn.finishedAt ?? now, turn.stopped ? "stopped" : "recovery");
    }
    await ctx.db.patch(turn._id, clearedInputs(now));
  }
}

export const sweep = internalMutation({
  // A test looks at one chat (`only`) as it will be later (`now`).
  args: { now: v.optional(v.number()), only: v.optional(v.id("conversations")) },
  returns: v.object({ refinalized: v.number(), abandoned: v.number(), requeued: v.number(), released: v.number() }),
  handler: async (ctx, args) => {
    if (!args.only) await ctx.runMutation(internal.tasks.reconcileMissingChats, {});
    const now = args.now ?? Date.now();
    let refinalized = 0;
    let abandoned = 0;
    let requeued = 0;
    let released = 0;
    // Everything below acts on unfinalized turns only (queued, running, waiting on a reset, or finished and not yet
    // finalized), so only those are read, through an index: not every finished turn of the last 300, each with what it
    // was told (pingdotgg/t3code#30359). A finalized turn's inputs are already let go, so both fields are unset.
    const turns = args.only
      ? await ctx.db.query("codexTurns").withIndex("by_conversation_status", (q) => q.eq("conversationId", args.only!)).collect()
      : await ctx.db.query("codexTurns").withIndex("by_inputs_cleared_finalized", (q) => q.eq("inputsClearedAt", undefined).eq("finalizedAt", undefined)).collect();
    const runners = await ctx.db.query("runners").collect();
    const runnerById = new Map(runners.map((runner) => [runner._id, runner]));
    if (!args.only) await clearFinishedInputs(ctx, now);

    // Chats whose turn this sweep already failed; finalizing that turn releases them.
    const handled = new Set<string>();
    for (const turn of turns) {
      // Repair legacy terminal traces too, without an older retry closing the
      // newer attempt that shares its run. The by_run index orders attempts.
      if (turn.status === "done" || turn.status === "error") {
        const latest = await ctx.db.query("codexTurns")
          .withIndex("by_run", (q) => q.eq("runId", turn.runId)).order("desc").first();
        if (latest?._id === turn._id) {
          await settleRunSpans(ctx, turn.runId, turn.finishedAt ?? now, turn.stopped ? "stopped" : "recovery");
        }
      }
      if (turn.finalizedAt) continue;
      if (turn.waiting && (turn.status === "queued" || turn.status === "error" && turn.retrying)) {
        // A reset wait is idle by design, even for days. Recover a missed
        // deadline without mistaking it for a dead runner or finalizing it.
        if (turn.waiting.until <= now) await ctx.scheduler.runAfter(0, internal.routing.releaseResetWait, { id: turn._id, until: turn.waiting.until });
        continue;
      }
      if (turn.retrying) {
        // A routing retry owns the shared run until it gives up or its bounded
        // grace expires. Existing delivery evidence permanently rules out a
        // retry, even when an earlier finalizer's lease has since expired.
        const finalizationStarted = turn.finalizingAt !== undefined || turn.reportedAt !== undefined
          || turn.savedAt !== undefined || turn.deliveredAt !== undefined;
        if (!finalizationStarted && now - (turn.finishedAt ?? turn.createdAt) < FINALIZE_LEASE_MS) continue;
        // Claim finalization ownership in this transaction, before scheduling
        // its action: any late retryOn now sees retrying cleared and loses.
        await ctx.db.patch(turn._id, { retrying: undefined });
      }
      // Not while a finalize that started recently may still be delivering.
      if ((turn.status === "done" || turn.status === "error") && (turn.finishedAt ?? 0) < now - RETRY_FINALIZE_MS
        && (turn.finalizingAt ?? 0) < now - FINALIZE_LEASE_MS) {
        await ctx.scheduler.runAfter(0, internal.codex.finalizeTurn, { id: turn._id });
        refinalized += 1;
        continue;
      }
      if (turn.status !== "queued" && turn.status !== "running") continue;
      if (turn.preparing) {
        if (now - (turn.lastHeartbeatAt ?? turn.createdAt) < STUCK_CHAT_MS) continue;
        await ctx.db.patch(turn._id, { preparing: undefined, status: "error", errorCode: "engine_failed", error: "Message preparation was interrupted. Send the message again.", finishedAt: now });
        await ctx.scheduler.runAfter(0, internal.codex.finalizeTurn, { id: turn._id });
        abandoned += 1;
        handled.add(turn.conversationId);
        continue;
      }
      // Perry's own upkeep (a stateless built-in job turn) does not sit on a computer that went away for ten or fifteen
      // minutes: a queued turn goes to another online computer that can run it, else it ends quietly, and the job runs
      // again at its next time (jobs.finished).
      const upkeep = turn.stateless === true;
      const health = turnHealth(turn, turn.runnerId ? runnerById.get(turn.runnerId) ?? null : null, now, upkeep);
      if (upkeep && health.abandon && turn.status === "queued" && turn.engine) {
        const chat = await ctx.db.get(turn.conversationId);
        const next = chat ? await pickRunner(ctx, chat, turn.engine) : null;
        if (next && next !== turn.runnerId) {
          await ctx.db.patch(turn._id, { runnerId: next, lastHeartbeatAt: now });
          continue;
        }
      }
      if (turn.status === "running") {
        const marked = (turn as typeof turn & { unresponsiveAt?: number }).unresponsiveAt;
        if (health.unresponsive && marked === undefined) {
          await ctx.db.patch(turn._id, { unresponsiveAt: now });
        } else if (!health.unresponsive && marked !== undefined) {
          await ctx.db.patch(turn._id, { unresponsiveAt: undefined });
        }
      }
      if (health.abandon) {
        if (turn.mediaKey && (await ctx.db.query("screenLooks").withIndex("by_turn", q => q.eq("turnId", turn._id)).collect())
          .some(frame => frame.path && !frame.kept)) await forgetScreenSession(ctx, turn);
        // What it had written so far is kept, as when the owner stops a turn.
        await ctx.db.patch(turn._id, {
          status: "error",
          errorCode: "offline",
          response: turn.response ?? await streamBody(ctx, turn),
          partial: undefined,
          error: turn.status === "queued"
            ? "The runner was offline, so this message was not answered. Start the runner and send it again."
            : "The runner stopped during this turn and did not come back. Start the runner and send the message again.",
          finishedAt: now,
        });
        await settleRunSpans(ctx, turn.runId, now, "recovery");
        await ctx.scheduler.runAfter(0, internal.codex.finalizeTurn, { id: turn._id });
        abandoned += 1;
        handled.add(turn.conversationId);
      }
    }

    // Steers whose reply is no longer running. finishTurn queues its own, so
    // these are left by turns this sweep failed, or whose chat is gone.
    const steers = await ctx.db.query("codexSteers").withIndex("by_status", (q) => q.eq("status", "pending")).take(100);
    for (const steer of steers) {
      if (args.only && steer.conversationId !== args.only) continue;
      const turn = await ctx.db.get(steer.turnId);
      if (turn?.status === "running") continue;
      if (!turn || !(await ctx.db.get(steer.conversationId))) {
        await ctx.db.delete(steer._id);
        await settleHandoffs(ctx, steer.runId, false);
      } else await queueSteer(ctx, steer, { error: "The reply ended before this message could join it." });
      requeued += 1;
    }

    // A chat marked busy with nothing queued or running behind it.
    const chats = args.only ? [await ctx.db.get(args.only)].filter((chat) => chat !== null)
      : await ctx.db.query("conversations").withIndex("by_pending_turns", (q) => q.gt("pendingTurns", 0)).collect();
    for (const chat of chats) {
      if (!chat.pendingTurns || chat.lastMessageAt > now - STUCK_CHAT_MS || handled.has(chat._id)) continue;
      const active = await ctx.db.query("codexTurns")
        .withIndex("by_conversation_status", (q) => q.eq("conversationId", chat._id).eq("status", "queued"))
        .first() ?? await ctx.db.query("codexTurns")
        .withIndex("by_conversation_status", (q) => q.eq("conversationId", chat._id).eq("status", "running"))
        .first();
      const unfinalized = turns.some((turn) => turn.conversationId === chat._id && !turn.finalizedAt && turn.status !== "queued" && turn.status !== "running");
      if (active || unfinalized) continue;
      await ctx.db.patch(chat._id, { pendingTurns: 0 });
      const runs = await ctx.db.query("runs")
        .withIndex("by_conversation", (q) => q.eq("conversationId", chat._id))
        .order("desc")
        .take(5);
      for (const run of runs) {
        if (run.status === "running" && run.startedAt < now - STUCK_CHAT_MS) {
          await ctx.db.patch(run._id, { status: "error", error: "This turn was interrupted before Codex answered. Send the message again.", errorCode: "restarted", finishedAt: now });
          await settleRunSpans(ctx, run._id, now, "recovery");
          await settleHandoffs(ctx, run._id, false);
        }
      }
      released += 1;
    }
    return { refinalized, abandoned, requeued, released };
  },
});
