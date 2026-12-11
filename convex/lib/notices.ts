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

/**
 * What a notice was about is over (the engine is signed in again): any of that topic still waiting, for a phone to
 * be told or for quiet hours or a call to end, is let go, so the owner is not told of a problem that has passed.
 * Answers how many were let go: none means what was said has already gone out.
 */
export async function withdrawNotices(ctx: MutationCtx, topics: Set<string>): Promise<number> {
  let withdrawn = 0;
  if (!topics.size) return withdrawn;
  const now = Date.now();
  const recent = await ctx.db.query("sent").withIndex("by_sent", (q) => q.gte("sentAt", now - WAIT_MOST_MS)).collect();
  for (const row of recent) {
    if (row.noticeClass && row.name && topics.has(row.name) && row.fromId?.startsWith(NOTICE) && row.cancelledAt === undefined) {
      await ctx.db.patch(row._id, { cancelledAt: now });
      withdrawn += 1;
    }
  }
  for (const row of await ctx.db.query("sent").withIndex("by_delivery", (q) => q.eq("deliveryState", "held")).take(200)) {
    if (row.noticeClass && row.name && topics.has(row.name)) {
      await ctx.db.patch(row._id, { deliveryState: "failed", cancelledAt: now, seenAt: now, deliveryError: "No longer needed." });
      withdrawn += 1;
    }
  }
  return withdrawn;
}
