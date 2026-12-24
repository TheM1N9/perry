import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { readActivity, titleOf } from "./dashboard";
import { withoutVisuals } from "../lib/visual";
import { activityPushConfigured, sendActivityPush } from "../server/live-activity";

/**
 * The phone's Live Activity for a running reply, kept current from here (its look is mobile/plugins/live-activity/ChatWidget.swift;
 * the phone's own updates, while the app is awake, are mobile/src/chats/live-activity.ts). The phone sends the system's tokens
 * (push.ts: one to start an activity, one for the activity, which chat it follows, whether the app is away), and a step, a
 * question, an approval or the end of the reply then calls touchActivity:
 *   - an activity is shown: an update (at most one every few seconds a phone), or its end;
 *   - none is, the app is away and the phone gave a token to start one: the activity is started by push.
 * The pushes go to Apple directly (server/live-activity.ts, which needs an APNs key on this computer; without it nothing is
 * sent). Local to this computer, which has the tokens.
 */

/** Pushes to one activity at least this far apart (Apple budgets them, and steps change quickly). */
const GAP_MS = 8_000;
/** After this long without a push the phone calls the activity out of date, so it says to open Perry. */
const STALE_S = 60;
/** An ended activity stays on the lock screen this long. */
const DISMISS_S = 4 * 60;
const STOPPED_DISMISS_S = 20;
/** A reply's activity is started by push once: not again for the same row within this long. */
const START_ONCE_MS = 10 * 60_000;

const vEnd = v.object({ state: v.union(v.literal("done"), v.literal("failed"), v.literal("stopped"), v.literal("gone")), step: v.string() });
export type End = { state: "done" | "failed" | "stopped" | "gone"; step: string };

/** A text's first line in plain words, as the phone shows it (mobile/src/chats/live-activity-watch.tsx). */
export function lineOf(text: string | undefined): string {
  const line = withoutVisuals(text ?? "").split("\n").map((part) => part.replace(/^[\s>#*\-•]+|^\d+[.)]\s+/g, "").replace(/[*_`~]+/g, "").trim()).find(Boolean) ?? "";
  return line.length > 110 ? `${line.slice(0, 109).trimEnd()}…` : line;
}

/**
 * This chat's reply changed: a step, a question or approval asked or answered, or it ended (`end`, said once and not held back;
 * built only when a phone follows the chat). Free when none does: one read of an index.
 */
export async function touchActivity(ctx: MutationCtx, chatId: Id<"conversations">, end?: () => Promise<End>) {
  const rows = await ctx.db.query("liveActivities").withIndex("by_chat", (q) => q.eq("follows", chatId)).collect();
  if (!rows.length) return;
  const now = Date.now();
  const last = end ? await end() : undefined;
  for (const row of rows) {
    if (last) {
      // Said once, then there is nothing more to follow: a phone with no activity up only stops following.
      if (row.token) await ctx.scheduler.runAfter(0, internal.liveActivity.deliver, { id: row._id, end: last });
      else await ctx.db.patch(row._id, { follows: undefined, startedAt: undefined, lastSaid: undefined, scheduled: undefined });
    } else if (row.token) {
      if (row.scheduled) continue;
      await ctx.db.patch(row._id, { scheduled: true });
      await ctx.scheduler.runAfter(Math.max(0, (row.lastPushAt ?? 0) + GAP_MS - now), internal.liveActivity.deliver, { id: row._id });
    } else if (row.startToken && row.away && (row.startedAt === undefined || now - row.startedAt > START_ONCE_MS)) {
      await ctx.db.patch(row._id, { startedAt: now });
      await ctx.scheduler.runAfter(0, internal.liveActivity.deliver, { id: row._id, start: true });
    }
  }
}

/** The row, and what the phone lets be said, with its throttle cleared: null when it is gone. */
export const claim = internalMutation({
  args: { id: v.id("liveActivities") },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.id);
    if (!row) return null;
    await ctx.db.patch(row._id, { scheduled: false, lastPushAt: Date.now() });
    const device = await ctx.db.get(row.device);
    return device ? { row: row as Doc<"liveActivities">, previews: device.notify?.previews !== false } : null;
  },
});

/** What the chat's reply is doing now: null once it is not running (its end is said by the one who ended it). */
export const snapshot = internalQuery({
  args: { chatId: v.id("conversations") },
  handler: async (ctx, args) => {
    const chat = await ctx.db.get(args.chatId);
    const activity = chat ? await readActivity(ctx, args.chatId) : null;
    if (!chat || !activity?.running) return { title: chat ? titleOf(chat) : "Perry", running: null };
    // Only a question of a turn still running, as the chat shows it (questions.pending): one left by a stopped turn waits on nobody.
    const asked = await ctx.db.query("userQuestions").withIndex("by_chat", (q) => q.eq("conversationId", args.chatId).eq("status", "pending")).collect();
    let question = false;
    for (const row of asked) {
      const turn = await ctx.db.get(row.turnId);
      if (turn?.status === "running" && !turn.stopRequested) { question = true; break; }
    }
    const approval = activity.step?.pose === "waiting" && activity.step.live;
    return {
      title: titleOf(chat),
      running: {
        startedAt: activity.startedAt,
        state: approval || question ? "needs-you" as const : "working" as const,
        step: approval ? "Waiting for your approval" : question ? "Has a question for you" : activity.step?.label ?? "Thinking",
      },
    };
  },
});

/** What Apple said: a token it no longer knows, or an activity that ended, is forgotten; else what was said is kept. */
export const outcome = internalMutation({
  args: { id: v.id("liveActivities"), result: v.union(v.literal("ok"), v.literal("gone"), v.literal("failed")), event: v.union(v.literal("start"), v.literal("update"), v.literal("end")), said: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.id);
    if (!row) return null;
    const over = { follows: undefined, token: undefined, startedAt: undefined, lastPushAt: undefined, lastSaid: undefined, scheduled: undefined };
    if (args.event === "end") await ctx.db.patch(row._id, over);
    else if (args.result === "gone") await ctx.db.patch(row._id, args.event === "start" ? { startToken: undefined, startedAt: undefined } : { token: undefined, lastSaid: undefined });
    else if (args.result === "ok" && args.event === "update") await ctx.db.patch(row._id, { lastSaid: args.said });
    return null;
  },
});

export const deliver = internalAction({
  args: { id: v.id("liveActivities"), end: v.optional(vEnd), start: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const claimed = await ctx.runMutation(internal.liveActivity.claim, { id: args.id });
    if (!claimed?.row.follows) return null;
    const { row, previews } = claimed;
    // No key for Apple on this computer: nothing to send.
    if (!activityPushConfigured()) return null;
    const now = Date.now();
    const seen = await ctx.runQuery(internal.liveActivity.snapshot, { chatId: row.follows! });
    // As little as a notification says without previews (notify.ts): not the chat's name nor what it is doing.
    const title = previews ? seen.title : "Perry";
    const event = args.end ? "end" as const : args.start ? "start" as const : "update" as const;
    let said: { title: string; state: string; step: string };
    let startedAt = now;
    if (args.end) said = { title, state: args.end.state === "gone" ? "stopped" : args.end.state, step: previews && args.end.state !== "gone" ? args.end.step : "" };
    else {
      // Nothing running: nothing to start or change (the reply's end comes as its own push).
      if (!seen.running) return null;
      startedAt = seen.running.startedAt;
      said = { title, state: seen.running.state, step: previews ? seen.running.step : "Working" };
    }
    const key = `${said.state}\n${said.step}\n${said.title}`;
    if (event === "update" && key === row.lastSaid) return null;
    const result = await sendActivityPush({
      token: event === "start" ? row.startToken! : row.token!, event,
      content: { ...said, startedAt: startedAt / 1000, ...(args.end ? { endedAt: now / 1000 } : {}) },
      ...(event === "start" ? { start: { chatId: row.follows!, alert: { title: said.title, body: "Perry is working on it" } } } : {}),
      ...(args.end ? { dismissAt: Math.floor(now / 1000) + (args.end.state === "gone" ? 0 : args.end.state === "stopped" ? STOPPED_DISMISS_S : DISMISS_S) } : { staleAt: Math.floor(now / 1000) + STALE_S }),
      // A new state is worth the phone's budget; a step on its own may wait for it.
      urgent: event !== "update" || said.state !== "working" || !row.lastSaid?.startsWith("working"),
    });
    if (result !== "off") await ctx.runMutation(internal.liveActivity.outcome, { id: args.id, result, event, said: key });
    return null;
  },
});
