import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { v } from "convex/values";
import { clip } from "./lib/plain";
import { noticeOn } from "./lib/notices";
import { noticeSaid } from "./notify";

/**
 * What the owner said in a call they would do (issue #601): a day later, one heads-up for each meeting that has
 * such things not on the to-do list yet, with what they were. Built from the meeting's saved actions, so it costs no
 * engine turn. The owner adds them from the meeting's notes, or asks Perry to.
 */
const FROM_MS = 20 * 3_600_000;
const TO_MS = 48 * 3_600_000;
const MOST_LISTED = 3;
const ME = /^(me|i|myself|you|owner|the owner)$/i;

/** An action is the owner's when it names them: as "me", or by their own name or first name. */
function isMine(owner: string | undefined, ownerName: string | undefined): boolean {
  const who = owner?.trim();
  if (!who) return false;
  if (ME.test(who)) return true;
  const mine = ownerName?.trim().toLowerCase();
  if (!mine) return false;
  const named = who.toLowerCase();
  // A first name alone is the owner's; another person with the same first name and a surname is not.
  return named === mine || (!/\s/.test(named) && mine.split(/\s+/)[0] === named);
}

export const sweep = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const install = await ctx.db.query("installation").first();
    if (!install || install.paused?.at || !noticeOn(install.notices, "headsUp")) return null;
    const now = Date.now();
    // Calls from the last three days, by their start, which is indexed: a few rows an hour.
    const recent = await ctx.db.query("meetings").withIndex("by_started", (q) => q.gte("startedAt", now - TO_MS - 6 * 3_600_000)).collect();
    for (const meeting of recent) {
      if (meeting.status !== "done" || !meeting.endedAt || now - meeting.endedAt < FROM_MS || now - meeting.endedAt > TO_MS) continue;
      const open = (meeting.actions ?? []).filter((action) => !action.todoId && isMine(action.owner, install.ownerName));
      if (!open.length) continue;
      const key = `followup:${meeting._id}`;
      if (await noticeSaid(ctx, key)) continue;
      const list = open.slice(0, MOST_LISTED).map((action) => `• ${clip(action.text, 120)}`).join("\n");
      const more = open.length > MOST_LISTED ? `\n…and ${open.length - MOST_LISTED} more.` : "";
      await ctx.scheduler.runAfter(0, internal.notify.notice, {
        kind: "headsUp", key, topic: `followup-${meeting._id}`,
        text: `From “${clip(meeting.title, 80)}”, you said you'd:\n${list}${more}\nAdd them to your to-do list from the meeting's notes, or ask me to.`,
      });
    }
    return null;
  },
});
