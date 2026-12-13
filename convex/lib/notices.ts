import { v, type Infer } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

/**
 * The classes of notice Perry raises on his own (issue #595, #602), beside the
 * heartbeat's findings and a job's results, which have none.
 *
 * Each class has its own switch in Settings → Messages from Perry (on the phone too: Settings → Notifications). None is
 * counted against the daily limit, nor held by it, so a notice never crowds out
 * a heartbeat finding and the other way round. Quiet hours and a call hold
 * every class except an urgent one, which talks through a call, and through
 * quiet hours too once the owner asked for "important only". While Perry is
 * paused none speaks: the owner stopped him on purpose.
 */
export const NOTICE_CLASSES = ["health", "brief", "recap", "headsUp", "news"] as const;
export type NoticeClass = (typeof NOTICE_CLASSES)[number];
export const vNoticeClass = v.union(v.literal("health"), v.literal("brief"), v.literal("recap"), v.literal("headsUp"), v.literal("news"));

/** Perry can't work (an engine signed out, a computer offline, a connector expired) and the owner has to act: urgent. */
export const URGENT: Record<NoticeClass, boolean> = { health: true, brief: false, recap: false, headsUp: false, news: false };

export const vNotices = v.object({
  health: v.optional(v.boolean()), brief: v.optional(v.boolean()), recap: v.optional(v.boolean()), headsUp: v.optional(v.boolean()), news: v.optional(v.boolean()),
});

/** Counts alone travel with the weekly card, so its local share image never needs to read notice text. */
export const vRecap = v.object({
  replies: v.number(), jobs: v.number(), meetings: v.number(), todos: v.number(), promises: v.number(), minutes: v.number(),
});
export type Recap = Infer<typeof vRecap>;

/** Missing means on. */
export const noticeOn = (notices: Partial<Record<NoticeClass, boolean>> | undefined, kind: NoticeClass) => notices?.[kind] !== false;

/** What a phone shows for a notice of this class when it hides previews, and the title it is shown with. */
export const NOTICE_TITLE: Record<NoticeClass, string> = { health: "Perry needs you", brief: "Your day", recap: "Your week with Perry", headsUp: "Heads-up", news: "Good news" };

/** What a later notice replaces, as kept on the notice's record: short, so the same name is found again. */
export const topicName = (topic: string) => topic.slice(0, 40);

/** A notice's place in `sent.fromId`: the server's own memory that this was said, whichever pet, phone or computer asked. */
export const NOTICE = "notice:";

/** Where the phone's notification for a notice goes, so a later one about the same topic replaces it (notify.ts, pushItem). */
export const PUSH = "push:";
export const collapseOf = (topic: string) => `notice-${topic}`.slice(0, 60);

/** What a notice says once the problem it raised is over, if it went out: a short "good news" for the same topic. */
export type Closure = { key: string; topic: string; text: string };

/** How far back a notice may still be open: its record is pruned after this (notify.ts, forgetOld). */
const OPEN_FOR_MS = 14 * 86_400_000;

/**
 * The problems in these topics are over (the engine is signed in again, the computer is back): a notice of one that
 * is still waiting, for a phone to be told or for quiet hours or a call to end, is let go, so the owner is not told
 * of what has passed. One that did go out is answered with `closing(topic, key)`, if it has words for it: at most one
 * for each topic, for the newest that went out. Those are returned to be raised as "good news" (notify.notice).
 *
 * Only health notices are settled (an indexed read of those of the last two weeks, which are few): the good news
 * that closes one carries the same topic, and is not itself a problem. A problem can last days, so this is not
 * bounded by how long a notice may wait.
 */
export async function settleNotices(ctx: MutationCtx, topics: Set<string>, closing?: (topic: string, key: string) => string | undefined): Promise<Closure[]> {
  if (!topics.size) return [];
  const now = Date.now();
  const health = await ctx.db.query("sent").withIndex("by_notice", (q) => q.eq("noticeClass", "health").gte("createdAt", now - OPEN_FOR_MS)).collect();
  const newest = new Map<string, Closure & { at: number }>();
  for (const row of health) {
    if (!row.name || !topics.has(row.name)) continue;
    if (row.deliveryState === "held") {
      await ctx.db.patch(row._id, { deliveryState: "failed", cancelledAt: now, seenAt: now, deliveryError: "No longer needed." });
      continue;
    }
    if (!row.fromId?.startsWith(NOTICE) || row.cancelledAt !== undefined) continue;
    await ctx.db.patch(row._id, { cancelledAt: now });
    // It went out if a phone was pushed to for it, or a messaging app was sent it, after it was raised.
    const wentOut = health.some((other) => other.createdAt >= row.createdAt && (other.fromId === `${PUSH}${collapseOf(row.name!)}` || (other.name === row.name && other.channel !== "web" && other.deliveryState === "delivered")));
    const key = row.fromId.slice(NOTICE.length);
    const text = wentOut ? closing?.(row.name, key) : undefined;
    if (text && row.createdAt >= (newest.get(row.name)?.at ?? 0)) newest.set(row.name, { key: `${key}:closed`, topic: row.name, text, at: row.createdAt });
  }
  return [...newest.values()].map(({ at: _at, ...closure }) => closure);
}

/** Where an "open" action goes. Each screen knows its own route for these (lib/notice-actions.ts, the phone's chats/notices.tsx). */
export const NOTICE_TARGETS = ["engines", "apps", "devices", "meeting", "todos", "job"] as const;
export type NoticeTarget = (typeof NOTICE_TARGETS)[number];

/**
 * The next step a notice carries, shown as a button on the notice itself: go to the screen that fixes it, or tick off or
 * snooze the to-do it is about. Nothing here is a new server action: each is what the notice already pointed to, and the
 * to-do ones are `todos.setDone` and `todos.pushBack`.
 */
export const vNoticeAction = v.union(
  v.object({ kind: v.literal("open"), label: v.string(), to: v.union(v.literal("engines"), v.literal("apps"), v.literal("devices"), v.literal("meeting"), v.literal("todos"), v.literal("job")), id: v.optional(v.string()) }),
  v.object({ kind: v.literal("done"), label: v.string(), todoId: v.id("todos") }),
  v.object({ kind: v.literal("snooze"), label: v.string(), todoId: v.id("todos"), minutes: v.number() }),
);
export type NoticeAction = Infer<typeof vNoticeAction>;
export const vNoticeActions = v.array(vNoticeAction);

/** How long a notice stays on the screens unless it says otherwise; a problem stays until it is over. */
export const SHOWN_FOR_MS: Record<NoticeClass, number> = { health: 3 * 86_400_000, brief: 86_400_000, recap: 2 * 86_400_000, headsUp: 86_400_000, news: 86_400_000 };

/**
 * Whether a notice is still worth showing or pushing: not settled, not put away, not past its time, and a to-do it asks
 * about still open and still due (ticked off or snoozed elsewhere, it is over).
 */
export async function noticeLive(ctx: QueryCtx, row: Doc<"sent">, now = Date.now()): Promise<boolean> {
  if (row.cancelledAt !== undefined || row.dismissedAt !== undefined) return false;
  if ((row.expiresAt ?? row.createdAt + SHOWN_FOR_MS[row.noticeClass ?? "news"]) <= now) return false;
  for (const action of row.actions ?? []) {
    if (action.kind === "open") continue;
    const todo = await ctx.db.get(action.todoId);
    if (!todo || todo.doneAt !== undefined || (todo.dueAt ?? 0) > now) return false;
  }
  return true;
}

/** Whether a notice for this key was already raised, so a sweep need not ask again. */
export async function noticeSaid(ctx: QueryCtx, key: string): Promise<boolean> {
  return Boolean(await ctx.db.query("sent").withIndex("by_from", (q) => q.eq("fromId", `${NOTICE}${key}`)).first());
}

/** Minutes past midnight on the owner's clock. */
function clockMinutes(timezone: string, at = Date.now()): number {
  const [hour, minute] = new Date(at).toLocaleTimeString("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hour12: false }).split(":").map(Number);
  return (hour % 24) * 60 + minute;
}
const minutesOf = (clock: string) => { const [hour, minute] = clock.split(":").map(Number); return hour * 60 + minute; };

/** Whether it is quiet now: between start and end, across midnight when end comes first. */
export function isQuiet(quiet: { start: string; end: string } | undefined, timezone: string, at = Date.now()): boolean {
  if (!quiet || quiet.start === quiet.end) return false;
  const now = clockMinutes(timezone, at);
  const start = minutesOf(quiet.start);
  const end = minutesOf(quiet.end);
  return start < end ? now >= start && now < end : now >= start || now < end;
}
