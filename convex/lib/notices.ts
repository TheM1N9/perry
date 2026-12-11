import { v } from "convex/values";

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
