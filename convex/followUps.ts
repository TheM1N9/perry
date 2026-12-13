import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { v } from "convex/values";
import { clip } from "./lib/plain";
import { noticeOn } from "./lib/notices";
import { noticeSaid } from "./notify";
import { zoneOf } from "./jobs";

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
export function isMine(owner: string | undefined, ownerName: string | undefined): boolean {
  const who = owner?.trim();
  if (!who) return false;
  if (ME.test(who)) return true;
  const mine = ownerName?.trim().toLowerCase();
  if (!mine) return false;
  const named = who.toLowerCase();
  // A first name alone is the owner's; another person with the same first name and a surname is not.
  return named === mine || (!/\s/.test(named) && mine.split(/\s+/)[0] === named);
}

/** A to-do that came out of a call, and whose time has passed, is mentioned once this long after it. */
const DUE_AFTER_MS = 3_600_000;
const DUE_UNTIL_MS = 3 * 86_400_000;
/** Calls this old may still have a commitment due. */
const COMMITMENTS_FROM_MS = 14 * 86_400_000;
const MOST_MEETINGS = 60;

export const sweep = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const install = await ctx.db.query("installation").first();
    if (!install || install.paused?.at || !noticeOn(install.notices, "headsUp")) return null;
    const now = Date.now();
    // Calls from the last two weeks, newest first and at most 60, by their start, which is indexed: a few rows an hour. Follow-ups look at the last two days of them; commitments at all.
    const lately = await ctx.db.query("meetings").withIndex("by_started", (q) => q.gte("startedAt", now - COMMITMENTS_FROM_MS)).order("desc").take(MOST_MEETINGS);
    const recent = lately.filter((meeting) => meeting.startedAt >= now - TO_MS - 6 * 3_600_000);
    for (const meeting of recent) {
      if (meeting.status !== "done" || !meeting.endedAt || now - meeting.endedAt < FROM_MS || now - meeting.endedAt > TO_MS) continue;
      const open = (meeting.actions ?? []).filter((action) => !action.todoId && isMine(action.owner, install.ownerName));
      if (!open.length) continue;
      const key = `followup:${meeting._id}`;
      if (await noticeSaid(ctx, key)) continue;
      const list = open.slice(0, MOST_LISTED).map((action) => `• ${clip(action.text, 120)}`).join("\n");
      const more = open.length > MOST_LISTED ? `\n…and ${open.length - MOST_LISTED} more.` : "";
      await ctx.scheduler.runAfter(0, internal.notify.notice, {
        kind: "headsUp", key, topic: `followup-${meeting._id}`, actions: [{ kind: "open", label: "Open notes", to: "meeting", id: meeting._id }],
        text: `From “${clip(meeting.title, 80)}”, you said you'd:\n${list}${more}\nAdd them to your to-do list from the meeting's notes, or ask me to.`,
      });
    }
    // What the owner took on in a call, now a to-do with a time that passed and is still not done: said once for that time
    // (snoozing it is a new time, so a new notice). The to-do's own reminder went when it came due; this says where it came from.
    for (const meeting of lately) {
      if (meeting.status !== "done") continue;
      for (const action of meeting.actions ?? []) {
        if (!action.todoId) continue;
        const todo = await ctx.db.get(action.todoId);
        if (!todo || todo.doneAt !== undefined || !todo.dueAt || todo.dueAt > now - DUE_AFTER_MS || todo.dueAt < now - DUE_UNTIL_MS) continue;
        const key = `commitment:${todo._id}:${todo.dueAt}`;
        if (await noticeSaid(ctx, key)) continue;
        await ctx.scheduler.runAfter(0, internal.notify.notice, {
          kind: "headsUp", key, topic: `commitment-${todo._id}`,
          text: `Still open: “${clip(todo.title, 120)}”, from “${clip(meeting.title, 80)}”. It was due ${new Date(todo.dueAt).toLocaleString("en-GB", { timeZone: zoneOf(install), weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false })}.`,
          actions: [{ kind: "done", label: "Mark done", todoId: todo._id }, { kind: "snooze", label: "Tomorrow", todoId: todo._id, minutes: 24 * 60 }, { kind: "open", label: "Open notes", to: "meeting", id: meeting._id }],
          expiresAt: now + 24 * 3_600_000,
        });
      }
    }
    return null;
  },
});
