import { CronDate } from "cron-parser";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { isMine } from "./followUps";
import { QUIET, zoneOf } from "./jobs";
import { assertDashboardKey } from "./lib/auth";
import { dayOf } from "./lib/jobUsage";
import { NOTICE, type Recap } from "./lib/notices";
import { clip } from "./lib/plain";
import { peopleOfYear } from "./people";

const empty = (): Recap => ({ replies: 0, jobs: 0, meetings: 0, todos: 0, promises: 0, minutes: 0 });
type Month = { month: number; counts: Recap; days: number; meeting?: string; todo?: string; routine?: string; promise?: string };
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** A single pass over completed work. Bucket by the owner's date of completion, including work started earlier.
 * Keep only counts, one memory per kind per month and short-lived lookups, never a year of prompts or notes. */
async function activity(ctx: QueryCtx, install: Doc<"installation"> | null, from: number, until: number) {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: zoneOf(install), year: "numeric", month: "2-digit", day: "2-digit" });
  const days = new Set<string>();
  const handled = new Set<string>();
  const months = new Map<number, Month>();
  function bucket(at: number) {
    const day = date.format(at);
    const month = Number(day.slice(5, 7));
    const item = months.get(month) ?? { month, counts: empty(), days: 0 };
    if (!days.has(day)) item.days++;
    days.add(day);
    months.set(month, item);
    return item;
  }

  // Exclude housekeeping, retries and messages that joined an existing reply. Older runs can predate turn records.
  type Routine = { name: string; runs: number; outputDays: Set<string>; credited?: string };
  const routines = new Map<Id<"jobs">, Routine>();
  const chats = new Map<Id<"conversations">, Routine | "reply" | null>();
  async function classify(id: Id<"conversations">) {
    const chat = await ctx.db.get(id);
    if (!chat || chat.taskId) return null;
    if (!chat.jobId) return "reply" as const;
    const job = await ctx.db.get(chat.jobId);
    if (!job || job.builtin || job.duplicateOf) return null;
    const routine = routines.get(job._id) ?? {
      name: job.name, runs: 0,
      outputDays: new Set(job.tokenUse?.days.filter(d => d.output > 0).map(d => d.day)),
    };
    routines.set(job._id, routine);
    return routine;
  }
  for await (const run of ctx.db.query("runs").withIndex("by_finished", q => q.gte("finishedAt", from).lt("finishedAt", until))) {
    if (run.status !== "ok") continue;
    if (!chats.has(run.conversationId)) chats.set(run.conversationId, await classify(run.conversationId));
    const source = chats.get(run.conversationId);
    if (!source) continue;
    const turn = await ctx.db.query("codexTurns").withIndex("by_run", q => q.eq("runId", run._id)).order("desc").first();
    if (turn?.flush || turn?.checkpoint || turn?.hidden || turn?.reactionOnly || turn?.kind === "compact" || turn?.stopped || turn?.retrying) continue;
    if (!turn && await ctx.db.query("codexSteers").withIndex("by_run", q => q.eq("runId", run._id)).first()) continue;
    const item = bucket(run.finishedAt!);
    // Only these labels can reach the week's card. Tool arguments, queries and file names stay in the chat.
    for (const call of run.toolCalls ?? []) {
      if (call === "web_search") handled.add("web research");
      if (call === "apply_patch") handled.add("file edits");
      if (call === "read_page") handled.add("reading pages");
      if (call === "image_generation") handled.add("drawing images");
      if (call === "run_action") handled.add("connected apps");
    }
    if (source === "reply") {
      item.counts.replies++;
      item.counts.minutes += 0.5;
    } else {
      source.runs++;
      item.routine ??= source.name;
      item.counts.jobs++;
      // A frequently polled job can have hundreds of runs. Credit it at most once per day with output.
      // The job rollup covers the past week. Older days rely on each run's own usage.
      // A quiet check still ran, but the engine spent tokens saying it had nothing to report.
      if (turn?.response?.trim() === QUIET && !turn.mediaKey) continue;
      const day = date.format(run.finishedAt!);
      // by_finished is chronological, so we only need the last day credited for each job.
      if (source.credited !== day && (source.outputDays.has(day) || (run.usage?.outputTokens ?? 0) > 0)) {
        source.credited = day;
        item.counts.minutes += 2;
      }
    }
  }

  const cleared = new Map<Id<"todos">, Month>();
  for await (const todo of ctx.db.query("todos").withIndex("by_done", q => q.gte("doneAt", from).lt("doneAt", until))) {
    const item = bucket(todo.doneAt!);
    item.counts.todos++;
    item.todo ??= clip(todo.title, 80);
    cleared.set(todo._id, item);
  }
  // The forward link is on the meeting. An old promise can be kept this week, even across New Year.
  for await (const meeting of ctx.db.query("meetings").withIndex("by_status", q => q.eq("status", "done").lt("startedAt", until))) {
    const written = meeting.writtenAt ?? meeting.endedAt ?? meeting.startedAt;
    if (written >= from && written < until) {
      const item = bucket(written);
      item.counts.meetings++;
      item.meeting ??= clip(meeting.title, 80);
    }
    for (const action of meeting.actions ?? []) {
      if (!action.todoId || !isMine(action.owner, install?.ownerName)) continue;
      const item = cleared.get(action.todoId);
      if (item) {
        item.counts.promises++;
        item.promise ??= clip(action.text, 80);
        cleared.delete(action.todoId);
      }
    }
  }
  const counts = empty();
  for (const item of months.values()) {
    for (const key of Object.keys(counts) as Array<keyof Recap>) counts[key] += item.counts[key];
  }
  return {
    counts, days: days.size, handled: [...handled], months: [...months.values()].sort((a, b) => a.month - b.month),
    routines: [...routines.values()].filter(r => r.runs > 1).sort((a, b) => b.runs - a.runs).slice(0, 3).map(({ name, runs }) => ({ name, runs })),
  };
}

/** First brief window each week. Local Mondays bound the previous week even when the clocks change. */
export async function weekly(ctx: MutationCtx, install: Doc<"installation">, now: number) {
  const zone = zoneOf(install);
  const monday = new CronDate(now, zone);
  monday.setDay(1);
  monday.setStartOfDay();
  const until = monday.getTime();
  const week = dayOf(until, zone);
  if (install.recapWeek && install.recapWeek >= week) return;
  await ctx.db.patch(install._id, { recapWeek: week });
  for (let i = 0; i < 7; i++) monday.subtractDay();
  monday.setStartOfDay();
  const from = monday.getTime();
  const { counts, days, handled } = await activity(ctx, install, from, until);
  if (!days) return;
  let alerts = 0;
  for await (const row of ctx.db.query("sent").withIndex("by_notice", q => q.eq("noticeClass", "headsUp").gte("createdAt", from).lt("createdAt", until))) {
    if (row.fromId?.startsWith(NOTICE)) alerts++;
  }
  const date = new Intl.DateTimeFormat("en-US", { timeZone: zone, month: "short", day: "numeric" });
  const saved = counts.minutes === 0.5 ? "30 seconds" : plural(Math.floor(counts.minutes), "minute");
  const lines = [
    `${date.format(from)} – ${date.format(until - 1)} · ${plural(counts.replies, "reply", "replies")}, ${plural(counts.jobs, "job run")}${alerts ? `, ${plural(alerts, "heads-up", "heads-ups")}` : ""}.`,
    ...(handled.length ? [`I helped with ${handled.slice(0, 2).join(" and ")}.`] : []),
    `${plural(counts.meetings, "meeting")} written up. You cleared ${plural(counts.todos, "to-do")} and kept ${plural(counts.promises, "meeting promise")}.`,
    counts.minutes ? `About ${saved} saved · 30 seconds per reply and 2 minutes per job on days it produced a result.` : "No time estimate this week. Only replies and jobs with results count.",
  ];
  await ctx.scheduler.runAfter(0, internal.notify.notice, {
    kind: "recap", key: `recap:${week}`, topic: "recap", recap: counts, text: lines.join("\n"),
  });
}

export const year = query({
  args: { key: v.string(), year: v.optional(v.number()) },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const install = await ctx.db.query("installation").first();
    const zone = zoneOf(install);
    const now = Date.now();
    const current = new CronDate(now, zone).getFullYear();
    const year = args.year ?? current;
    if (!Number.isInteger(year) || year < 2000 || year > current) throw new Error("Choose a past or current year.");
    const from = new CronDate(`${year}-01-01`, zone).getTime();
    const until = Math.min(now + 1, new CronDate(`${year + 1}-01-01`, zone).getTime());
    return { year, current, ...await activity(ctx, install, from, until), people: await peopleOfYear(ctx, from, until) };
  },
});
