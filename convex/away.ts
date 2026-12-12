import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { assertDashboardKey } from "./lib/auth";
import { isPendingForOwner } from "./approvals";

/**
 * "While you were away": what happened since the owner last looked, summed up without an engine turn. The screens keep
 * when each device last looked and ask from then (`since`); the summary covers the later of that and the last time
 * any screen showed this card (`awaySeen`), so what one device told the owner isn't told again on another.
 * Each line names its thing (`ref`) and the screen turns it into its own address.
 *
 * The optional one-sentence top line from a quick-tier model is not made here: the lines are short enough to read.
 */

/** How many lines of each kind are named; the rest are counted. */
const NAMED = 3;
/** Runs read at most: a long absence on a busy install is summed from the most recent ones. */
const RUNS_READ = 200;

export type AwayRef =
  | { kind: "chat"; id: Id<"conversations"> }
  | { kind: "meeting"; id: Id<"meetings"> }
  | { kind: "needs-you" }
  | { kind: "todos" };

export type AwayLine = { text: string; ref: AwayRef };
export type AwaySection = "waiting" | "failed" | "finished" | "notable";
export type AwaySummary = {
  /** What the summary covers: from here. */
  since: number;
  sections: Array<{ section: AwaySection; title: string; lines: AwayLine[] }>;
};

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** The chat's name, or nothing when it is gone (deleted chats are left out) or it is a built-in job's, which runs all day and is never news. */
async function chatName(ctx: QueryCtx, id: Id<"conversations">): Promise<string | null> {
  const chat = await ctx.db.get(id);
  if (!chat) return null;
  if (chat.jobId && (await ctx.db.get(chat.jobId))?.builtin) return null;
  return chat.title?.trim() || "A chat";
}

export const summary = query({
  args: { key: v.string(), since: v.number() },
  handler: async (ctx, args): Promise<AwaySummary> => {
    assertDashboardKey(args.key);
    const seen = (await ctx.db.query("awaySeen").first())?.at ?? 0;
    const since = Math.max(args.since, seen);
    const sections: AwaySummary["sections"] = [];
    const add = (section: AwaySection, title: string, lines: AwayLine[]) => { if (lines.length) sections.push({ section, title, lines }); };

    // What waits for the owner now, whenever it came.
    const waiting: AwayLine[] = [];
    const approvals = await ctx.db.query("approvals").withIndex("by_status", (q) => q.eq("status", "pending")).take(100);
    const live = (await Promise.all(approvals.map((row) => isPendingForOwner(ctx, row)))).filter(Boolean).length;
    const questions = (await ctx.db.query("userQuestions").withIndex("by_status", (q) => q.eq("status", "pending")).take(100)).length;
    if (live + questions) waiting.push({ text: `${plural(live + questions, "decision")} waiting for you`, ref: { kind: "needs-you" } });
    add("waiting", "Waiting for you", waiting);

    // Runs since: the ones that went wrong, then the ones that finished.
    const runs = await ctx.db.query("runs").withIndex("by_started", (q) => q.gte("startedAt", since)).order("desc").take(RUNS_READ);
    const failed: AwayLine[] = [];
    const finished: AwayLine[] = [];
    let failures = 0;
    let done = 0;
    const named = new Set<string>();
    const names = new Map<string, string | null>();
    for (const run of runs) {
      if (run.status !== "error" && run.status !== "ok") continue;
      // One lookup for each chat, however many runs it had: the map lives for this call only.
      if (!names.has(run.conversationId)) names.set(run.conversationId, await chatName(ctx, run.conversationId));
      const name = names.get(run.conversationId)!;
      if (name === null) continue;
      if (run.status === "error") {
        failures += 1;
        if (failed.length < NAMED && !named.has(`e${run.conversationId}`)) { named.add(`e${run.conversationId}`); failed.push({ text: `${name} stopped: ${(run.error ?? "it didn't finish").slice(0, 80)}`, ref: { kind: "chat", id: run.conversationId } }); }
      } else {
        done += 1;
        if (finished.length < NAMED && !named.has(`o${run.conversationId}`)) { named.add(`o${run.conversationId}`); finished.push({ text: run.summary ? `${name}: ${run.summary}` : `${name} finished`, ref: { kind: "chat", id: run.conversationId } }); }
      }
    }
    if (failures > failed.length) failed.push({ text: `and ${failures - failed.length} more that didn't finish`, ref: { kind: "needs-you" } });
    if (done > finished.length) finished.push({ text: `and ${plural(done - finished.length, "more run")} finished`, ref: { kind: "needs-you" } });
    add("failed", "Didn't finish", failed);
    add("finished", "Finished", finished);

    // Notable: meetings written up, schedules that ran, to-dos that came due.
    const notable: AwayLine[] = [];
    const meetings = await ctx.db.query("meetings").withIndex("by_status", (q) => q.eq("status", "done").gte("startedAt", since - 24 * 60 * 60_000)).take(50);
    for (const meeting of meetings) if ((meeting.endedAt ?? 0) >= since && notable.length < NAMED) notable.push({ text: `Notes ready: ${meeting.title}`, ref: { kind: "meeting", id: meeting._id } });
    const jobs = (await ctx.db.query("jobs").take(200)).filter((job: Doc<"jobs">) => job.enabled && !job.builtin && (job.lastRunAt ?? 0) >= since);
    if (jobs.length) notable.push({ text: `${plural(jobs.length, "schedule")} ran: ${jobs.slice(0, 2).map((job) => job.name).join(", ")}${jobs.length > 2 ? "…" : ""}`, ref: { kind: "needs-you" } });
    const late = (await ctx.db.query("todos").withIndex("by_done", (q) => q.eq("doneAt", undefined)).take(200)).filter((todo) => todo.dueAt !== undefined && todo.dueAt >= since && todo.dueAt <= Date.now());
    if (late.length) notable.push({ text: `${plural(late.length, "to-do")} came due`, ref: { kind: "todos" } });
    add("notable", "Also", notable);

    return { since, sections };
  },
});

/** The owner has read it (or sent it away): no screen tells them what came before now again. */
export const seen = mutation({
  args: { key: v.string(), at: v.number() },
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    const at = Math.min(args.at, Date.now());
    const row = await ctx.db.query("awaySeen").first();
    if (!row) await ctx.db.insert("awaySeen", { at });
    else if (row.at < at) await ctx.db.patch(row._id, { at });
    return null;
  },
});
