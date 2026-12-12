import { v } from "convex/values";
import { query } from "./_generated/server";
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
