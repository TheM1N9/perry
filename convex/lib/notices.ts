import { v } from "convex/values";
import type { MutationCtx } from "../_generated/server";

/**
 * The classes of notice Perry raises on his own (issue #595, #602), beside the
 * heartbeat's findings and a job's results, which have none.
 *
 * Each class has its own switch in Settings → Messages from Perry. None is
 * counted against the daily limit, nor held by it, so a notice never crowds out
 * a heartbeat finding and the other way round. Quiet hours and a call hold
 * every class except an urgent one, which talks through a call, and through
 * quiet hours too once the owner asked for "important only". While Perry is
 * paused none speaks: the owner stopped him on purpose.
 */
export const NOTICE_CLASSES = ["health", "brief", "headsUp", "news"] as const;
export type NoticeClass = (typeof NOTICE_CLASSES)[number];
export const vNoticeClass = v.union(v.literal("health"), v.literal("brief"), v.literal("headsUp"), v.literal("news"));

/** Perry can't work (an engine signed out, a computer offline, a connector expired) and the owner has to act: urgent. */
export const URGENT: Record<NoticeClass, boolean> = { health: true, brief: false, headsUp: false, news: false };

export const vNotices = v.object({
  health: v.optional(v.boolean()), brief: v.optional(v.boolean()), headsUp: v.optional(v.boolean()), news: v.optional(v.boolean()),
});

/** Missing means on. */
export const noticeOn = (notices: Partial<Record<NoticeClass, boolean>> | undefined, kind: NoticeClass) => notices?.[kind] !== false;

/** What a phone shows for a notice of this class when it hides previews, and the title it is shown with. */
export const NOTICE_TITLE: Record<NoticeClass, string> = { health: "Perry needs you", brief: "Your day", headsUp: "Heads-up", news: "Good news" };

/** What a later notice replaces, as kept on the notice's record: short, so the same name is found again. */
export const topicName = (topic: string) => topic.slice(0, 40);

/** A notice's place in `sent.fromId`: the server's own memory that this was said, whichever pet, phone or computer asked. */
export const NOTICE = "notice:";
/** How long a notice may wait to be said; after it, it is let go (push waits no longer, and a record is pruned in two weeks). */
const WAIT_MOST_MS = 24 * 3_600_000;

/** Where the phone's notification for a notice goes, so a later one about the same topic replaces it (notify.ts, pushItem). */
export const PUSH = "push:";
export const collapseOf = (topic: string) => `notice-${topic}`.slice(0, 60);

/** What a notice says once the problem it raised is over, if it went out: a short "good news" for the same topic. */
export type Closure = { key: string; topic: string; text: string };

/**
 * The problems in these topics are over (the engine is signed in again, the computer is back): a notice of one that
 * is still waiting, for a phone to be told or for quiet hours or a call to end, is let go, so the owner is not told
 * of what has passed. One that did go out is answered with `closing(topic)`, if it has words for it. Those are
 * returned to be raised as "good news" (notify.notice), one for each notice that went out, keyed by it.
 *
 * Only health notices are settled: the good news that closes one carries the same topic, and is not itself a problem.
 */
export async function settleNotices(ctx: MutationCtx, topics: Set<string>, closing?: (topic: string) => string | undefined): Promise<Closure[]> {
  const closures: Closure[] = [];
  if (!topics.size) return closures;
  const now = Date.now();
  const recent = await ctx.db.query("sent").withIndex("by_sent", (q) => q.gte("sentAt", now - WAIT_MOST_MS)).collect();
  for (const row of recent) {
    if (row.noticeClass !== "health" || !row.name || !topics.has(row.name) || !row.fromId?.startsWith(NOTICE) || row.cancelledAt !== undefined) continue;
    await ctx.db.patch(row._id, { cancelledAt: now });
    // It went out if a phone was pushed to for it, or a messaging app was sent it, after it was raised.
    const wentOut = recent.some((other) => other.createdAt >= row.createdAt && other.noticeClass === "health" && (other.fromId === `${PUSH}${collapseOf(row.name!)}` || (other.name === row.name && other.channel !== "web" && other.deliveryState === "delivered")));
    const text = wentOut ? closing?.(row.name) : undefined;
    if (text) closures.push({ key: `${row.fromId.slice(NOTICE.length)}:closed`, topic: row.name, text });
  }
  for (const row of await ctx.db.query("sent").withIndex("by_delivery", (q) => q.eq("deliveryState", "held")).take(200)) {
    if (row.noticeClass === "health" && row.name && topics.has(row.name)) await ctx.db.patch(row._id, { deliveryState: "failed", cancelledAt: now, seenAt: now, deliveryError: "No longer needed." });
  }
  return closures;
}
