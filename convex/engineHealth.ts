import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { v } from "convex/values";
import { engineReady, isOnline, statusesOf } from "./engines";
import { defaultEngine, guestEngine } from "./installation";
import { ENGINE_LABELS, ENGINES, type EngineKind } from "./lib/engines";
import { noticeOn } from "./lib/notices";
import { BACKGROUND_CAP, roomOf } from "./lib/routing";
import { limitWarning, standing } from "./lib/usage";
import { noticeSaid, withdrawNotices } from "./notify";
import { liveRunners, usageByEngine, usedEngines } from "./usage";

/**
 * Perry telling the owner when an engine they rely on can't carry on (issue #591, #595): signed out on every
 * computer that has it, close to its plan's limit, or past it. One notice for each state of each engine
 * (notify.notice, class "health"); the phone replaces an earlier one for the same engine (topic
 * `engine-<kind>`). Nothing here switches an engine: a warning says which other engine is signed in with room, and the
 * owner changes their own setting in Settings → Engines.
 *
 * An engine is relied on when it is the default, the one for chats with other people, the one for meetings, or one
 * Perry ran on this week.
 */

/** A sign-out shorter than this is a computer restarting or a read that failed, not something to tell the owner. */
const SIGNED_OUT_FOR_MS = 10 * 60_000;
/** "Running low" is said for a window of a day or more; a five-hour one fills and resets many times a day and is only said once it is used up. */
const DAY_MIN = 1440;
/** Two reads of one window may differ by a few seconds in when it resets: the hour is the state. */
const hourOf = (at: number | undefined) => at === undefined ? 0 : Math.round(at / 3_600_000);

/** A plan window is a state of its own: the notice is said once for each reset of it. */
const stateKey = (kind: EngineKind, state: string) => `engine:${kind}:${state}`;

export const sweep = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const install = await ctx.db.query("installation").first();
    if (!install) return null;
    const now = Date.now();
    const runners = await liveRunners(ctx);
    const online = runners.filter(isOnline);
    // Nothing is known of a computer that is off: its engines are neither signed out nor in (a computer gone for long is #597's).
    if (!online.length) return null;
    const reliedOn = new Set<EngineKind>(await usedEngines(ctx));
    for (const kind of [await defaultEngine(ctx), await guestEngine(ctx), install.meetingEngine]) if (kind) reliedOn.add(kind);
    const usage = usageByEngine(runners);
    const ready = (kind: EngineKind) => online.some((runner) => engineReady(runner, kind));
    const installedOn = (kind: EngineKind) => online.filter((runner) => statusesOf(runner).some((status) => status.kind === kind && status.installed));
    const timeZone = install.timezone;
    // Another signed-in engine with room, for the owner to pick if they choose: never picked for them.
    const other = (kind: EngineKind) => ENGINES.filter((engine) => engine !== kind && ready(engine) && roomOf(engine, usage[engine], now, BACKGROUND_CAP).state === "room")
      .sort((a, b) => Number(reliedOn.has(b)) - Number(reliedOn.has(a)))[0];
    const outSince = { ...install.engineOutSince };
    let outChanged = false;
    const speaks = noticeOn(install.notices, "health");
    /** Engines with nothing wrong now: what was still waiting to be said of them is let go. */
    const fine = new Set<string>();
    const say = async (key: string, text: string, kind: EngineKind) => {
      if (!speaks || await noticeSaid(ctx, key)) return;
      await ctx.scheduler.runAfter(0, internal.notify.notice, { kind: "health", key, text, topic: `engine-${kind}` });
    };

    for (const kind of reliedOn) {
      const label = ENGINE_LABELS[kind];
      const where = installedOn(kind);
      // Signed out: installed on a computer that is on, and signed in on none of them.
      if (where.length && !ready(kind)) {
        if (outSince[kind] === undefined) { outSince[kind] = now; outChanged = true; }
        if (now - outSince[kind]! < SIGNED_OUT_FOR_MS) continue;
        const names = where.map((runner) => runner.name).join(", ");
        await say(stateKey(kind, `signed-out:${outSince[kind]}`), `${label} is signed out on ${names}, so replies and background jobs that use it wait. Sign in again in Settings → Engines.`, kind);
        continue;
      }
      if (outSince[kind] !== undefined) { delete outSince[kind]; outChanged = true; }
      if (!ready(kind)) continue;
      const { level, window, hit } = standing(usage[kind], now);
      const warning = limitWarning(kind, usage[kind], now, timeZone);
      if (!warning || level === "ok") fine.add(`engine-${kind}`);
      if (!warning || level === "ok" || (level === "low" && window?.minutes !== undefined && window.minutes < DAY_MIN)) continue;
      const instead = other(kind);
      const suggestion = instead ? ` ${ENGINE_LABELS[instead]} is signed in and has room: say so if you want to use it until then (Settings → Engines).` : "";
      // Once for each reset of the window that decides it; a limit with no reset to name, once for each time it was hit.
      await say(stateKey(kind, `${level}:${window?.label ?? "limit"}:${hourOf(window?.resetsAt ?? hit?.at)}`), `${warning.title}. ${warning.detail}${suggestion}`, kind);
    }
    // An engine no longer relied on is let go, so a new sign-out later counts as new.
    for (const kind of Object.keys(outSince)) if (!reliedOn.has(kind as EngineKind)) { delete outSince[kind]; outChanged = true; }
    await withdrawNotices(ctx, fine);
    if (outChanged) await ctx.db.patch(install._id, { engineOutSince: outSince });
    return null;
  },
});
