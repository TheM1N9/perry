import { briefTime } from "./rhythm";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { v } from "convex/values";
import { APPROVAL_TTL_MS, isPendingForOwner } from "./approvals";
import { ownerClock, zoneOf } from "./jobs";
import { clip } from "./lib/plain";
import { noticeOn } from "./lib/notices";
import { pendingOwnerQuestions } from "./questions";
import { weekly } from "./recap";
import { briefOf } from "./todos";

/**
 * The daily brief (issue #598, #595): once a day, at the chosen time or the usual start, a short
 * plain message of what is on today, built from what Perry already keeps and with no engine turn: the meetings
 * still to come, the to-dos that are overdue, due today, or have no date (which never remind, so this is the only
 * place they speak), what waits on the owner, and the streak. A day with nothing to say sends nothing.
 *
 * Cheap: every five minutes it reads at most the installation and rhythm rows; only when the time has come, once a day,
 * does it read the day's meetings, the open to-dos and what waits.
 */
const LATE_MS = 4 * 3_600_000;
const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const sweep = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const install = await ctx.db.query("installation").first();
    if (!install || install.paused?.at) return null;
    const daily = noticeOn(install.notices, "brief");
    const recap = noticeOn(install.notices, "recap");
    if (!daily && !recap) return null;
    const timezone = zoneOf(install);
    const now = Date.now();
    const today = new Date(now).toLocaleDateString("en-CA", { timeZone: timezone });
    if (install.briefDay === today && !recap) return null;
    const late = minutes(ownerClock(timezone, now)) - minutes(briefTime(install, await ctx.db.query("rhythm").first()));
    if (late < 0) return null;
    // Last week is still useful after lunch, even when today's brief would be stale.
    if (recap) await weekly(ctx, install, now);
    if (!daily || install.briefDay === today) return null;
    // One a day: this day is spoken for, whether or not there is anything to say, and a brief more than a few hours late (the computer was off) is let go.
    await ctx.db.patch(install._id, { briefDay: today });
    if (late * 60_000 > LATE_MS) return null;

    const lines: string[] = [];
    const meetings = (await ctx.db.query("upcomingMeetings").collect())
      .filter((meeting) => meeting.startsAt >= now && new Date(meeting.startsAt).toLocaleDateString("en-CA", { timeZone: timezone }) === today)
      .sort((a, b) => a.startsAt - b.startsAt);
    if (meetings.length) {
      const first = meetings[0];
      lines.push(`${plural(meetings.length, "meeting")}, the first at ${ownerClock(timezone, first.startsAt)} (${clip(first.title, 50)})`);
    }
    const todos = await briefOf(ctx, timezone);
    const parts = [
      todos.overdue ? `${todos.overdue} overdue` : "", todos.today ? `${todos.today} due today` : "", todos.undated ? `${todos.undated} with no date` : "",
    ].filter(Boolean);
    if (parts.length) lines.push(`${plural(todos.overdue + todos.today + todos.undated, "to-do")}: ${parts.join(", ")}`);
    const approvals = (await Promise.all((await ctx.db.query("approvals").withIndex("by_status", (q) => q.eq("status", "pending").gt("createdAt", now - APPROVAL_TTL_MS)).collect())
      .map((row) => isPendingForOwner(ctx, row)))).filter(Boolean).length;
    const questions = (await pendingOwnerQuestions(ctx)).length;
    const tasks = (await ctx.db.query("tasks").withIndex("by_status", (q) => q.eq("status", "blocked")).collect()).filter((task) => task.question && (task.decision?.snoozedUntil ?? 0) <= now).length;
    const waiting = [approvals ? plural(approvals, "approval") : "", questions ? plural(questions, "question") : "", tasks ? plural(tasks, "task") : ""].filter(Boolean);
    if (waiting.length) lines.push(`${waiting.join(", ")} waiting on you`);
    // A streak is company for a brief, not a reason for one.
    if (!lines.length) return null;
    if (todos.streak >= 2) lines.push(`A ${todos.streak}-day to-do streak`);
    await ctx.scheduler.runAfter(0, internal.notify.notice, { kind: "brief", key: `brief:${today}`, topic: "brief", actions: [{ kind: "open", label: "Open to-dos", to: "todos" }], expiresAt: now + 12 * 3_600_000, text: `Today:\n${lines.map((line) => `• ${line}`).join("\n")}` });
    return null;
  },
});
