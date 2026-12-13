import { v } from "convex/values";
import { mutation, query, type QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { listMessages } from "./lib/agent";
import { authenticate } from "./runner";
import { hide, savedValues } from "./vault";
import { timezoneOf } from "./jobs";
import { assertDashboardKey } from "./lib/auth";
import { clip } from "./lib/plain";

const MAX = 3;
const DAY = 86_400_000;
const WEEK = 7 * DAY;

/**
 * What the empty new-chat screen offers the owner to start with, from what Perry already holds: the next meeting,
 * to-dos that are late or due today, a promise someone made in a recent meeting, and the last chat. No model is asked;
 * it is a few indexed reads, and being a live query it follows the data, so a ticked to-do or a finished meeting is
 * gone at once. `at` only moves on every few minutes, so one that has passed by the clock goes too.
 * Empty means a brand-new owner: the page shows its fixed examples then.
 */
export const forNewChat = query({
  args: { key: v.string(), at: v.number() },
  handler: async (ctx, args): Promise<string[]> => {
    assertDashboardKey(args.key);
    const now = Date.now();
    const timezone = await timezoneOf(ctx);
    const clock = (at: number) => new Date(at).toLocaleTimeString("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit" }).replace(":00", "").toLowerCase();
    const day = (at: number) => new Date(at).toLocaleDateString("en-CA", { timeZone: timezone });
    const today = day(now);
    const out: string[] = [];

    const meeting = (await ctx.db.query("upcomingMeetings").collect())
      .filter((row) => !row.dismissedAt && row.endsAt > now && row.startsAt < now + DAY)
      .sort((a, b) => a.startsAt - b.startsAt)[0];
    if (meeting) out.push(`Prep for ${clip(meeting.title, 40)}${meeting.startsAt > now ? ` at ${clock(meeting.startsAt)}` : ""}`);

    const todos = (await ctx.db.query("todos").withIndex("by_done", (q) => q.eq("doneAt", undefined)).collect())
      .filter((todo) => todo.dueAt !== undefined && day(todo.dueAt) <= today)
      .sort((a, b) => a.dueAt! - b.dueAt!);
    for (const todo of todos.slice(0, 2)) out.push(`Help me finish: ${clip(todo.title, 40)}`);

    // A promise someone else made in a meeting this week that is not yet a to-do of the owner's.
    let read = 0;
    for await (const row of ctx.db.query("meetings").withIndex("by_started", (q) => q.gt("startedAt", now - WEEK)).order("desc")) {
      if (++read > 10 || out.length >= MAX + 2) break;
      if (row.status !== "done") continue;
      const promise = (row.actions ?? []).find((action) => action.owner && !/^you$/i.test(action.owner) && !action.todoId);
      if (promise) { out.push(`Follow up with ${clip(promise.owner, 24)}: ${clip(promise.text, 40)}`); break; }
    }

    const chat = await ctx.db.query("conversations").withIndex("by_channel_last", (q) => q.eq("channel", "web")).order("desc").first();
    if (chat?.title && !chat.jobId && !chat.taskId && !chat.parentConversationId && chat.lastMessageAt > now - 3 * DAY) out.push(`Pick up: ${clip(chat.title, 40)}`);

    return out.slice(0, MAX);
  },
});

export const enabled = query({
  args: { key: v.string() },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    return Boolean((await ctx.db.query("installation").unique())?.suggestSince);
  },
});

export const setEnabled = mutation({
  args: { key: v.string(), enabled: v.boolean() },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const install = await ctx.db.query("installation").unique();
    if (!install) throw new Error("Finish setting up Perry first.");
    await ctx.db.patch(install._id, { suggestSince: args.enabled ? Date.now() : undefined });
  },
});

const turnArgs = { token: v.string(), id: v.id("codexTurns") };

/** Only the runner that answered, and only while that reply is still current and opted in. */
async function eligible(ctx: QueryCtx, args: { token: string; id: Id<"codexTurns"> }) {
  const runner = await authenticate(ctx, args.token);
  const install = await ctx.db.query("installation").unique();
  const since = install?.suggestSince;
  if (!since || install.paused) return;
  const turn = await ctx.db.get(args.id);
  if (!turn || turn.runnerId !== runner._id || turn.status !== "done" || !turn.response || turn.stopped || turn.createdAt < since
    || turn.guest || turn.hidden || turn.checkpoint || turn.preparation || turn.reactionEvent || turn.flush || turn.kind === "compact") return;
  const chat = await ctx.db.get(turn.conversationId);
  if (!chat || chat.channel !== "web" || chat.contactId || chat.taskId || chat.jobId || chat.parentConversationId) return;
  if (await ctx.db.query("notes").withIndex("by_live_chat", q => q.eq("liveChatId", chat._id)).first()) return;
  // A message added while Perry worked may have its own run, but the same reply.
  const latest = await ctx.db.query("runs").withIndex("by_conversation", q => q.eq("conversationId", chat._id)).order("desc").first();
  if (!latest || latest.status === "error") return;
  if (latest._id !== turn.runId) {
    const steer = await ctx.db.query("codexSteers").withIndex("by_run", q => q.eq("runId", latest._id)).first();
    if (steer?.turnId !== turn._id || steer.status !== "applied") return;
  }
  return { turn, chat, since, response: turn.response };
}

export const context = query({
  args: turnArgs,
  handler: async (ctx, args): Promise<string | null> => {
    const current = await eligible(ctx, args);
    if (!current) return null;
    const { turn, chat, response } = current;
    const values = await savedValues(ctx);
    const clean = (text: string, limit: number) => hide(text, values).replace(/<!-- (attachments|memories):[^>]+ -->/g, "").trim().slice(-limit);
    // The history writer may still be saving this turn. Include it just once, with any mid-reply instructions.
    const { page } = await listMessages(ctx, { threadId: chat.threadId, excludeToolMessages: true, paginationOpts: { cursor: null, numItems: 6 } });
    const recent = page.filter(row => row.runId !== turn.runId && ["user", "assistant"].includes(row.message.role))
      .slice(0, 4).reverse().map(row => ({ role: row.message.role, text: clean(row.text, 800) }));
    const added = await ctx.db.query("codexSteers").withIndex("by_turn_status", q => q.eq("turnId", turn._id).eq("status", "applied")).order("desc").take(4);
    for (const text of [turn.prompt, ...added.reverse().filter(row => !row.hidden).map(row => row.prompt)]) {
      recent.push({ role: "user", text: clean(text, 1200) });
    }
    recent.push({ role: "assistant", text: clean(response, 2400) });
    return JSON.stringify(recent);
  },
});

export const save = mutation({
  args: { ...turnArgs, text: v.string() },
  handler: async (ctx, args) => {
    const current = await eligible(ctx, args);
    const text = args.text.trim();
    if (!current || !text || text.length > 140 || /^[/$]|[\r\n]/.test(text)) return;
    const { chat, turn, since } = current;
    await ctx.db.patch(chat._id, { followUp: { runId: turn.runId, text: hide(text, await savedValues(ctx)), since } });
  },
});
