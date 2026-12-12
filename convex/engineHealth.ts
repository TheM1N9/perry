import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { v } from "convex/values";
import { engineReady, isOnline, statusesOf } from "./engines";
import { defaultEngine, guestEngine } from "./installation";
import { ENGINE_LABELS, ENGINES, type EngineKind } from "./lib/engines";
import { noticeOn, settleNotices } from "./lib/notices";
import { BACKGROUND_CAP, roomOf } from "./lib/routing";
import { limitWarning, standing } from "./lib/usage";
import { noticeSaid } from "./notify";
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

/**
 * Every few minutes, and cheap: the computers and the engines they reported are read from the few runner rows,
 * and the runs of the week (to know which engines are relied on) only when some engine is in trouble.
 */
export const sweep = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const install = await ctx.db.query("installation").first();
    if (!install) return null;
    const now = Date.now();
    const runners = await liveRunners(ctx);
    const online = runners.filter(isOnline);
    // Nothing is known of a computer that is off: its engines are neither signed out nor in (a computer gone for long is computerHealth's).
    if (!online.length) return null;
    const usage = usageByEngine(runners);
    const ready = (kind: EngineKind) => online.some((runner) => engineReady(runner, kind));
    const installedOn = (kind: EngineKind) => online.filter((runner) => statusesOf(runner).some((status) => status.kind === kind && status.installed));
    const timeZone = install.timezone;

    // What is wrong with each engine now, if anything: signed out, or its plan low (a window of a day or more) or used up.
    const trouble = new Map<EngineKind, { key: string; text: string }>();
    const outSince = { ...install.engineOutSince };
    let outChanged = false;
    for (const kind of ENGINES) {
      const where = installedOn(kind);
      if (where.length && !ready(kind)) {
        if (outSince[kind] === undefined) { outSince[kind] = now; outChanged = true; }
        // A short sign-out is a computer restarting or a read that failed: not yet something to say.
        if (now - outSince[kind]! >= SIGNED_OUT_FOR_MS) {
          trouble.set(kind, { key: stateKey(kind, `signed-out:${outSince[kind]}`), text: `${ENGINE_LABELS[kind]} is signed out on ${where.map((runner) => runner.name).join(", ")}, so replies and background jobs that use it wait. Sign in again in Settings → Engines.` });
        }
        continue;
      }
      if (outSince[kind] !== undefined) { delete outSince[kind]; outChanged = true; }
      if (!ready(kind) || !usage[kind]) continue;
      const { level, window, hit } = standing(usage[kind], now);
      const warning = level === "ok" ? null : limitWarning(kind, usage[kind], now, timeZone);
      if (!warning || (level === "low" && window?.minutes !== undefined && window.minutes < DAY_MIN)) continue;
      // Once for each reset of the window that decides it; a limit with no reset to name, once for each time it was hit.
      trouble.set(kind, { key: stateKey(kind, `${level}:${window?.label ?? "limit"}:${hourOf(window?.resetsAt ?? hit?.at)}`), text: `${warning.title}. ${warning.detail}` });
    }
    if (outChanged) await ctx.db.patch(install._id, { engineOutSince: outSince });
    // What was still waiting to be said of an engine that is well again is let go.
    // Only an engine that is signed in with room is past its trouble: one that is out of view (its computer off, uninstalled) is not.
    const recovered = ENGINES.filter((kind) => !trouble.has(kind) && ready(kind) && (!usage[kind] || standing(usage[kind], now).level === "ok"));
    const closures = await settleNotices(ctx, new Set(recovered.map((kind) => `engine-${kind}`)),
      (topic, key) => {
        const label = ENGINE_LABELS[topic.slice("engine-".length) as EngineKind] ?? "An engine";
        return key.includes(":signed-out:") ? `${label} is signed in again.` : `${label} has room on its plan again.`;
      });
    for (const closure of closures) await ctx.scheduler.runAfter(0, internal.notify.notice, { kind: "news", ...closure });
    if (!trouble.size || !noticeOn(install.notices, "health")) return null;

    // Only the engines the owner relies on are worth a notice: the default, the one for chats with other people, for meetings, or any Perry ran on this week.
    const reliedOn = new Set<EngineKind>(await usedEngines(ctx));
    for (const kind of [await defaultEngine(ctx), await guestEngine(ctx), install.meetingEngine]) if (kind) reliedOn.add(kind);
    for (const [kind, found] of trouble) {
      if (!reliedOn.has(kind) || await noticeSaid(ctx, found.key)) continue;
      // Another signed-in engine with room, for the owner to pick if they choose: never picked for them.
      const instead = ENGINES.filter((engine) => engine !== kind && ready(engine) && roomOf(engine, usage[engine], now, BACKGROUND_CAP).state === "room")
        .sort((a, b) => Number(reliedOn.has(b)) - Number(reliedOn.has(a)))[0];
      const suggestion = instead && !found.key.includes(":signed-out:") ? ` ${ENGINE_LABELS[instead]} is signed in and has room: say so if you want to use it until then (Settings → Engines).` : "";
      await ctx.scheduler.runAfter(0, internal.notify.notice, { kind: "health", key: found.key, text: `${found.text}${suggestion}`, topic: `engine-${kind}`, actions: [{ kind: "open", label: "Open Engines", to: "engines" }] });
    }
    return null;
  },
});
