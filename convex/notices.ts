import { choiceFor, feedback, rank, respond as answer } from "./rhythm";
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import { vRoutineOffer } from "./schema";
import { assertDashboardKey } from "./lib/auth";
import { NOTICE, NOTICE_CLASSES, noticeLive, SHOWN_FOR_MS, vNoticeActions, vNoticeClass, vRecap, type NoticeAction, type NoticeClass } from "./lib/notices";

/**
 * Perry's own notices (notify.notice) as the screens show them: the dashboard, the pet and the phone each list what is
 * still open, with the button its notice carries. The push and the messaging app say it once; this is where it stays
 * until the problem is over, the owner puts it away, or its time passes. Read from the same `sent` records the push
 * reads its words from, so there is no second copy of any notice.
 */
export type OpenNotice = { id: Doc<"sent">["_id"]; kind: NoticeClass; recap?: Doc<"sent">["recap"]; text: string; at: number; actions: NoticeAction[]; choice?: string; quiet?: boolean; offer?: Doc<"sent">["offer"] };

const MOST_SHOWN = 4;
/** Read more than are shown: a notice also has a record for each push and messaging copy, and some are settled or put away. */
const READ_EACH = 60;

export const open = query({
  args: { key: v.string() },
  returns: v.array(v.object({ id: v.id("sent"), kind: vNoticeClass, recap: v.optional(vRecap), text: v.string(), at: v.number(), actions: vNoticeActions, choice: v.optional(v.string()), quiet: v.optional(v.boolean()), offer: v.optional(vRoutineOffer) })),
  handler: async (ctx, args): Promise<OpenNotice[]> => {
    assertDashboardKey(args.key);
    const now = Date.now();
    const rhythm = await ctx.db.query("rhythm").first();
    const found: (OpenNotice & { order: number })[] = [];
    for (const kind of NOTICE_CLASSES) {
      // Only a record of the notice itself, not the copy that went to a messaging app; and only the last few days of it.
      const rows = await ctx.db.query("sent").withIndex("by_notice", (q) => q.eq("noticeClass", kind).gte("createdAt", now - SHOWN_FOR_MS[kind])).order("desc").take(READ_EACH);
      for (const row of rows) {
        if (!row.fromId?.startsWith(NOTICE) || (row.breakAt ?? 0) > now || !await noticeLive(ctx, row, now)) continue;
        const key = row.fromId.slice(NOTICE.length);
        const choice = choiceFor(rhythm, row._id);
        if (key.startsWith("rhythm:") && !choice) continue;
        const order = rank(rhythm, kind, key);
        found.push({ id: row._id, kind, recap: row.recap, text: row.text, at: row.shownAt ?? row.createdAt, actions: row.actions ?? [], choice, order, quiet: order < 0, offer: row.offer });
      }
    }
    return found.sort((a, b) => b.order - a.order || b.at - a.at).slice(0, MOST_SHOWN).map(({ order: _order, ...notice }) => notice);
  },
});

/** Put a notice away on every screen. */
export const dismiss = mutation({
  args: { key: v.string(), id: v.id("sent") },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const row = await ctx.db.get(args.id);
    if (row?.noticeClass && row.fromId?.startsWith(NOTICE) && row.dismissedAt === undefined) {
      if (row.fromId.startsWith("notice:rhythm:")) await answer(ctx, row._id, false);
      else await feedback(ctx, row, "dismissed");
      await ctx.db.patch(row._id, { dismissedAt: Date.now() });
    }
    return null;
  },
});

/** Open is distinct from an explicit choice. Tapping a push alone never accepts a suggestion. */
export const respond = mutation({
  // The settings choice survives pruning of its card. Match the exact saved id, even after 14 days.
  args: { key: v.string(), id: v.string(), choice: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    if (args.choice !== undefined) await answer(ctx, args.id, args.choice);
    else {
      const id = ctx.db.normalizeId("sent", args.id);
      const row = id && await ctx.db.get(id);
      if (row) await feedback(ctx, row, "opened");
    }
    return null;
  },
});
