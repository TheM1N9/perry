import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { v } from "convex/values";
import { isOnline } from "./engines";
import { ownerClock } from "./jobs";
import { noticeOn, withdrawNotices } from "./lib/notices";
import { noticeSaid, noticeWentOut } from "./notify";
import { liveRunners } from "./usage";

/**
 * Perry telling the owner that none of their computers has been seen for a while (issue #597, #595): the heartbeat and
 * scheduled jobs run there, so nothing runs until one is back. This has to run on the server, since the computer is
 * the thing that is missing.
 *
 * Only when every computer is gone, not one of several that sleeps at night; only in the hours the heartbeat works
 * (08:00 to 22:30 on the owner's clock), so a laptop closed for the night says nothing; and not before half an
 * hour. One notice for each outage (the time it was last seen is its key), and when a computer is back, the notice is
 * replaced by "back online" if it had gone out, or let go if it was still waiting.
 */
const GONE_FOR_MS = 30 * 60_000;
const FROM = "08:00";
const UNTIL = "22:30";

export const sweep = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const install = await ctx.db.query("installation").first();
    if (!install || install.paused?.at) return null;
    const runners = await liveRunners(ctx);
    // No computer was ever paired: nothing is missing.
    if (!runners.length) return null;
    const now = Date.now();
    if (runners.some(isOnline)) {
      if (install.offlineSince === undefined) return null;
      await ctx.db.patch(install._id, { offlineSince: undefined });
      // Told of already: say it is over, in the place that said it. Still waiting for quiet hours or a call: never said.
      const said = await noticeWentOut(ctx, "computer-offline", install.offlineSince);
      await withdrawNotices(ctx, new Set(["computer-offline"]));
      if (said) await ctx.scheduler.runAfter(0, internal.notify.notice, { kind: "health", key: `computer:back:${install.offlineSince}`, topic: "computer-offline", text: "Your computer is back online. Scheduled jobs and the heartbeat are running again." });
      return null;
    }
    const newest = runners.reduce((best, runner) => (runner.lastSeenAt ?? 0) > (best.lastSeenAt ?? 0) ? runner : best);
    const seen = newest.lastSeenAt;
    if (!seen || now - seen < GONE_FOR_MS || install.offlineSince === seen) return null;
    const clock = ownerClock(install.timezone ?? "UTC", now);
    if (clock < FROM || clock > UNTIL || !noticeOn(install.notices, "health")) return null;
    const key = `computer:offline:${seen}`;
    if (await noticeSaid(ctx, key)) return null;
    await ctx.db.patch(install._id, { offlineSince: seen });
    await ctx.scheduler.runAfter(0, internal.notify.notice, {
      kind: "health", key, topic: "computer-offline",
      text: `Your ${newest.name} has been offline since ${ownerClock(install.timezone ?? "UTC", seen)}, so scheduled jobs and the heartbeat haven't run. They carry on when it is back.`,
    });
    return null;
  },
});
