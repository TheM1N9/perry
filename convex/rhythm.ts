import { CronDate } from "cron-parser";
import { v } from "convex/values";
import { ArgumentError } from "../server/validate";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import { zoneOf } from "./jobs";
import { assertDashboardKey } from "./lib/auth";
import { NOTICE, noticeLive, type NoticeClass } from "./lib/notices";

type Rhythm = Doc<"rhythm">;
type Day = Rhythm["days"][number];
type Taste = Rhythm["tastes"][number];
type Install = Doc<"installation">;
const DAY = 86_400_000;
const clock = (hour: number) => String(hour % 24).padStart(2, "0") + ":00";
const first = (mask: number) => 31 - Math.clz32(mask & -mask);
const last = (mask: number) => 31 - Math.clz32(mask);
// Prefer actual desk use. A phone-only day can still contribute, without a late tap extending a desk day.
// A session continuing past midnight is not the next day's start. The early hours still count for
// quiet-hour suggestions, and an explicit start (including before 04:00) always wins.
const work = (day: Day) => ((day.dashboard | day.pet) & ~0xf) || ((day.phone | day.acted | day.opened) & ~0xf);
const empty = () => ({ days: [], tastes: [] });

/** A local calendar day number, independent of 23/25-hour days. No timestamps or event contents in the history. */
function local(install: Install) {
  const now = new CronDate(Date.now(), zoneOf(install));
  const date = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY;
  return { date, hour: now.getHours(), minute: now.getMinutes() };
}

function history(rhythm: Rhythm | null, date: number) {
  return (rhythm?.days ?? []).filter(day => day.date < date && day.date > date - 28);
}

/** Three complete days before adapting. Prefer the same weekday when seen three times, otherwise pool days.
 * The most recent fortnight has twice the weight. Counting a busy pet once per hour keeps it from drowning out opens. */
function hours(rhythm: Rhythm | null, date: number) {
  const days = history(rhythm, date).filter(work);
  const same = days.filter(day => (date - day.date) % 7 === 0);
  const selected = same.length >= 3 ? same : days;
  const sample = selected.flatMap(day => date - day.date <= 14 ? [day, day] : [day]);
  const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const starts = sample.map(day => first(work(day)));
  const stops = sample.filter(day => first(work(day)) !== last(work(day))).map(day => last(work(day)) + 1);
  const start = rhythm?.start ?? (days.length >= 3 ? clock(median(starts)) : undefined);
  const stop = rhythm?.stop ?? (selected.filter(d => first(work(d)) !== last(work(d))).length >= 3 ? clock(median(stops)) : undefined);
  const reads = days.filter(d => d.brief);
  const briefRead = reads.length >= 3 ? clock(median(reads.map(d => first(d.brief)))) : undefined;
  return { start, stop, briefRead, sample, days };
}

export function briefTime(install: Install | null, rhythm: Rhythm | null) {
  return install?.briefAt ?? (install && !rhythm?.disabled ? hours(rhythm, local(install).date).start : undefined) ?? "08:00";
}

// Keep only the publisher, never an account, meeting, job id, title or message. A recovery and an outage
// have the same publisher but different classes. Unknown publishers share the class's fallback bucket.
const sources: Record<string, string> = {
  followup: "Meeting follow-ups", commitment: "Overdue commitments", cal: "Calendar changes",
  "meeting-brief": "Meeting previews", brief: "Daily briefs", engine: "Engine updates",
  connector: "App connections", computer: "Computer updates", job: "Schedule updates",
};
const fallback: Record<NoticeClass, string> = { news: "Good news", headsUp: "Other heads-ups", health: "Problems", brief: "Daily briefs", recap: "Weekly recaps" };
function sourceOf(key: string) {
  const prefix = key.split(":", 1)[0];
  return Object.prototype.hasOwnProperty.call(sources, prefix) ? prefix : "other";
}
const label = (t: Taste) => sources[t.source] ?? fallback[t.kind];
const decay = (t: Taste) => 0.5 ** (Math.max(0, Date.now() - t.at) / (21 * DAY));

function priority(t?: Taste) {
  if (!t || t.kind === "health") return 0;
  const weight = decay(t);
  if (t.change === "less" && (t.dismissed - t.opened - 2 * t.acted - t.snoozed) * weight >= 2) return -1;
  if (t.change === "first" && (t.acted + t.opened - t.dismissed) * weight >= 2) return 1;
  return 0;
}

export function rank(rhythm: Rhythm | null, kind: NoticeClass, key: string) {
  if (kind === "health") return 3;
  if (key.startsWith("rhythm:")) return 2;
  if (rhythm?.disabled) return 0;
  return priority(rhythm?.tastes.find(t => t.kind === kind && t.source === sourceOf(key)));
}

/** A flexible nudge can wait up to two hours for a meeting to end, a usual check-in or a gap in desk activity.
 * Never delay a meeting preview, calendar change or a notice beyond its useful life. */
export async function nextBreak(ctx: QueryCtx, install: Install, rhythm: Rhythm | null, key: string, expiresAt?: number) {
  if (rhythm?.disabled || /^(meeting-brief|cal|rhythm):/.test(key)) return;
  const now = Date.now();
  const { date, hour, minute } = local(install);
  const { sample, days, start, stop } = hours(rhythm, date);
  let at = now;
  if (days.length >= 3 && start && stop) {
    // 23:xx is a stop at midnight. A manually chosen shift can also cross midnight.
    const working = (time: string) => start < stop ? start <= time && time < stop : time >= start || time < stop;
    for (let h = hour; h <= hour + 2 && h < 24 && working(clock(h)); h++) {
      const bit = 1 << h;
      const free = sample.filter(d => !(d.busy & bit));
      const checking = free.filter(d => (d.phone | d.acted | d.opened) & bit);
      const away = free.filter(d => !(work(d) & bit) && first(work(d)) < h && last(work(d)) > h);
      if (Math.max(checking.length, away.length) < sample.length / 2) continue;
      if (h !== hour) at = now - now % 60_000 + ((h - hour) * 60 - minute) * 60_000;
      break;
    }
  }
  const meetings = await ctx.db.query("upcomingMeetings").collect();
  for (const m of meetings.sort((a, b) => a.startsAt - b.startsAt)) {
    if (m.startsAt <= at && m.endsAt > at) at = m.endsAt;
  }
  at = Math.min(at, now + 2 * 3_600_000);
  return at > now && at + 60_000 < (expiresAt ?? Infinity) ? at : undefined;
}

/** Local-only cards use the same notice record and switches, without forwarding learned behaviour to a messenger. */
async function card(ctx: MutationCtx, kind: NoticeClass, text: string) {
  const result = await ctx.runMutation(internal.notify.recordNotice, { kind, key: `rhythm:${crypto.randomUUID()}`, text });
  return result?.id;
}

export async function observe(ctx: MutationCtx, signal: Exclude<keyof Day, "date">, brief = false) {
  const rhythm = await ctx.db.query("rhythm").first();
  if (rhythm?.disabled) return;
  const install = await ctx.db.query("installation").first();
  if (!install || install.paused?.at) return;
  const { date, hour } = local(install);
  const day = rhythm?.days.find(d => d.date === date) ?? { date, dashboard: 0, pet: 0, phone: 0, busy: 0, brief: 0, opened: 0, acted: 0 };
  const bit = 1 << hour;
  if ((day[signal] & bit) && (!brief || day.brief & bit)) return;
  day[signal] |= bit;
  if (brief) day.brief |= bit;
  const days = [...history(rhythm, date), day];
  if (!rhythm) {
    await ctx.db.insert("rhythm", { ...empty(), days });
    return;
  }
  await ctx.db.patch(rhythm._id, { days });
  if (signal === "busy" || rhythm.asked || install.quietHours) return;
  const { start, stop, days: completed } = hours(rhythm, date);
  const reads = completed.filter(d => d.opened || d.acted);
  if (!start || !stop || reads.length < 3) return;
  const recent = [...reads, day].reduce((mask, d) => mask | d.opened | d.acted, 0);
  const from = Math.max(20, Number(stop.slice(0, 2)), last(recent) + 1);
  const until = Math.min(Number(start.slice(0, 2)), first(recent));
  if (from >= 24 || until < 4 || until > 12 || 24 - from + until < 6 || stop <= start) return;
  const offer = { start: clock(from), end: clock(until) };
  const id = await card(ctx, "headsUp", `You haven't opened or acted on notices after ${offer.start}. Quiet them until ${offer.end}?`);
  if (id) await ctx.db.patch(rhythm._id, { asked: true, offer: { ...offer, id } });
}

/** The phone opens its authenticated events stream on foreground, including when push permission is off. */
export const phone = internalMutation({ args: {}, handler: async ctx => { await observe(ctx, "phone"); } });

export async function feedback(ctx: MutationCtx, row: Doc<"sent">, event: "opened" | "acted" | "snoozed" | "dismissed") {
  const kind = row.noticeClass;
  if (!kind || !row.fromId?.startsWith(NOTICE) || row.fromId.startsWith("notice:rhythm:")) return;
  if (row.dismissedAt !== undefined || row.acted || (event === "opened" && row.opened)) return;
  if (!await noticeLive(ctx, row)) return;
  if (event !== "dismissed") await observe(ctx, event === "opened" ? "opened" : "acted", kind === "brief");
  const rhythm = await ctx.db.query("rhythm").first();
  if (rhythm?.disabled) return;
  if (event !== "dismissed") await ctx.db.patch(row._id, event === "opened" ? { opened: true } : { acted: true });
  const source = sourceOf(row.fromId.slice(NOTICE.length));
  const tastes = rhythm?.tastes ?? [];
  let t = tastes.find(other => other.kind === kind && other.source === source);
  if (!t) {
    t = { kind, source, at: Date.now(), opened: 0, acted: 0, snoozed: 0, dismissed: 0, dismissals: 0 };
    tastes.push(t);
  }
  const weight = decay(t);
  for (const field of ["opened", "acted", "snoozed", "dismissed"] as const) t[field] *= weight;
  t.at = Date.now();
  t[event]++;
  if (event === "dismissed") t.dismissals++;
  if (kind !== "health" && t.change !== "keep") {
    const less = t.dismissals >= 6 && t.dismissed - t.opened - 2 * t.acted - t.snoozed >= 5;
    const first = t.acted + t.opened >= 3 && t.dismissed < 1;
    if ((less && t.change !== "less") || (first && t.change !== "first")) {
      const name = label(t).toLowerCase();
      const text = less ? `You've dismissed ${name} ${t.dismissals} times. I'll keep them here without sending alerts.`
        : `You often respond to ${name}. I'll show them first.`;
      const id = await card(ctx, kind, text);
      if (id) { t.change = less ? "less" : "first"; t.explanation = id; }
    }
  }
  if (rhythm) await ctx.db.patch(rhythm._id, { tastes });
  else await ctx.db.insert("rhythm", { ...empty(), tastes });
}

export function choiceFor(rhythm: Rhythm | null, id: Id<"sent">) {
  if (rhythm?.disabled) return;
  if (rhythm?.offer?.id === id) return "Use quiet hours";
  if (rhythm?.tastes.some(t => t.explanation === id && priority(t))) return "Undo";
}

export async function clearOffer(ctx: MutationCtx) {
  const rhythm = await ctx.db.query("rhythm").first();
  if (!rhythm?.offer) return;
  await ctx.db.patch(rhythm._id, { offer: undefined });
  if (await ctx.db.get(rhythm.offer.id)) await ctx.db.patch(rhythm.offer.id, { dismissedAt: Date.now() });
}

/** Only the exact offer still pending can set hours. A stale button cannot overwrite a manual change. */
export async function respond(ctx: MutationCtx, id: string, accept: boolean) {
  const rhythm = await ctx.db.query("rhythm").first();
  if (!rhythm || rhythm.disabled) return;
  if (rhythm.offer?.id === id) {
    const install = await ctx.db.query("installation").first();
    if (accept && install && !install.quietHours) {
      const { start, end } = rhythm.offer;
      await ctx.runMutation(internal.installation.setManners, { setting: "quietHours", quietHours: { start, end } });
    } else await clearOffer(ctx);
    return;
  }
  const t = rhythm.tastes.find(item => item.explanation === id);
  if (!t || !accept) return;
  t.change = "keep";
  const explanation = t.explanation!;
  delete t.explanation;
  await ctx.db.patch(rhythm._id, { tastes: rhythm.tastes });
  if (await ctx.db.get(explanation)) await ctx.db.patch(explanation, { dismissedAt: Date.now() });
}

export function summary(install: Install | null, rhythm: Rhythm | null) {
  const { start, stop, days, briefRead } = hours(rhythm, install ? local(install).date : 0);
  const changes = rhythm?.tastes.flatMap(t => {
    const order = priority(t);
    return order && t.explanation ? [{ id: t.explanation, label: label(t), less: order < 0 }] : [];
  }) ?? [];
  return {
    enabled: !rhythm?.disabled, start, stop, briefRead, days: days.length,
    custom: !!(rhythm?.start || rhythm?.stop), fixedBrief: !!install?.briefAt,
    offer: rhythm?.offer, changes,
  };
}

export const edit = mutation({
  args: {
    key: v.string(), action: v.union(v.literal("enable"), v.literal("disable"), v.literal("reset"), v.literal("hours"), v.literal("autoBrief")),
    start: v.optional(v.string()), stop: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const install = await ctx.db.query("installation").first();
    if (!install) throw new ArgumentError("Finish setting up Perry first.");
    if (args.action === "autoBrief") {
      await ctx.db.patch(install._id, { briefAt: undefined });
      return;
    }
    const rhythm = await ctx.db.query("rhythm").first();
    if (args.action === "hours") {
      const { start, stop } = args;
      if (start !== undefined || stop !== undefined) {
        const valid = /^([01]\d|2[0-3]):[0-5]\d$/;
        if (!start || !stop || !valid.test(start) || !valid.test(stop) || start === stop) throw new ArgumentError("Choose two different times.");
      }
      await clearOffer(ctx);
      if (rhythm) await ctx.db.patch(rhythm._id, { start, stop });
      else await ctx.db.insert("rhythm", { ...empty(), start, stop });
      return;
    }
    // A reset or disabling learning also releases nudges that were waiting just for a learned break.
    if (args.action !== "enable") {
      const pending = await ctx.db.query("sent").withIndex("by_break", q => q.gt("breakAt", 0)).collect();
      // Leave messenger copies due for the minute sweep so it still rechecks liveness and the class switch.
      for (const row of pending) await ctx.db.patch(row._id, { breakAt: row.noticeId ? Date.now() : undefined });
    }
    const disabled = args.action === "disable" || (args.action === "reset" && !!rhythm?.disabled);
    if (!rhythm) await ctx.db.insert("rhythm", { ...empty(), disabled });
    else if (args.action === "reset") await ctx.db.replace(rhythm._id, { ...empty(), disabled });
    else await ctx.db.patch(rhythm._id, { disabled });
  },
});
