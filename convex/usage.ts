import { v } from "convex/values";
import { internalQuery, mutation, query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { assertDashboardKey } from "./lib/auth";
import { ENGINES, isEngine, RUNNABLE_ENGINES, type EngineKind } from "./lib/engines";
import { engineFor } from "./installation";
import { newestUsage, USAGE_REPORTS, type EngineUsage } from "./lib/usage";
import { authenticate } from "./runner";
import { vEngine, vLimitHit, vPlanLimits } from "./schema";

/**
 * How much of each engine's subscription is used and what is left, as the
 * engines report it (runner/index.ts reads them), and Perry's own share: the
 * tokens its replies, jobs and tasks used, from each run's usage.
 *
 * The limits are kept on the runner that read them, one entry per engine.
 * Settings shows each computer's own, since two may be signed in to two
 * accounts. Where one answer is needed (a warning, /usage) the newest wins.
 */

const HOUR = 3_600_000;
/** How far back Perry's share is counted. */
const SHARE_MS = 7 * 24 * HOUR;
/** Runs read for it, at most: far more than a week of replies. */
const RUNS_READ = 5_000;

/** An engine's limits, or a limit it hit, or a turn that went through again after one, or a read of its limits that failed. */
export const report = mutation({
  args: { token: v.string(), engine: vEngine, limits: v.optional(vPlanLimits), hit: v.optional(v.union(vLimitHit, v.null())), unread: v.optional(vLimitHit) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const before: EngineUsage = runner.usage?.[args.engine] ?? {};
    const limits = args.limits ?? before.limits;
    // null: a turn went through, so the last hit is over.
    // So is one of a plan, once the sign-in is one without (an API key).
    const planGone = Boolean(args.limits && !args.limits.windows.length && before.limits?.windows.length);
    const hit = args.hit ? { at: args.hit.at, message: args.hit.message.slice(0, 500) } : args.hit === null || planGone ? undefined : before.hit;
    // Until a read succeeds, Settings → Engines says why the last one failed rather than waiting for it.
    const unread = args.limits ? undefined : args.unread ? { at: args.unread.at, message: args.unread.message.slice(0, 500) } : before.unread;
    const next: EngineUsage = { ...(limits ? { limits } : {}), ...(hit ? { hit } : {}), ...(unread ? { unread } : {}) };
    // A fresh reading, or a failed one, counts as read even when nothing changed: Settings → Engines's refresh waits for it.
    const read = args.limits || args.unread ? { usageReadAt: Date.now() } : {};
    if (JSON.stringify(next) === JSON.stringify(before)) {
      if (args.limits || args.unread) await ctx.db.patch(runner._id, read);
      return null;
    }
    await ctx.db.patch(runner._id, { usage: { ...runner.usage, [args.engine]: next }, ...read });
    return null;
  },
});

/** A refresh asked again within this is the same one: the runner is already reading. */
const REFRESH_GAP_MS = 10_000;

/** From Settings → Engines: read every signed-in engine's plan limits now, not at the next five minutes. */
export const requestRefresh = mutation({
  args: { key: v.string() },
  returns: v.number(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const install = await ctx.db.query("installation").first();
    if (!install) throw new Error("Perry isn't set up yet.");
    const now = Date.now();
    if (install.usageRefreshAt && now - install.usageRefreshAt < REFRESH_GAP_MS) return install.usageRefreshAt;
    await ctx.db.patch(install._id, { usageRefreshAt: now });
    return now;
  },
});

/** For a runner: when the owner last asked for a refresh, so it reads every engine's limits again. */
export const refreshAt = query({
  args: { token: v.string() },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, args) => {
    await authenticate(ctx, args.token);
    return (await ctx.db.query("installation").first())?.usageRefreshAt ?? null;
  },
});

/** The engine a finished run's label names ("claude/opus · high", "codex subscription", lib/commands.ts runLabel). */
const labelled = (run: Doc<"runs">): EngineKind | undefined => {
  const named = run.model?.match(/^(\w+)(?:\/| subscription)/)?.[1];
  return isEngine(named) ? named : undefined;
};

/** The engine a run was on: its label says, else its chat's (or the default it follows). None for a run refused for want of one. */
const engineOfRun = async (ctx: QueryCtx, run: Doc<"runs">, chat: Doc<"conversations"> | null): Promise<EngineKind | undefined> => labelled(run) ?? (chat ? await engineFor(ctx, chat) : undefined);

/** Each engine's usage, the newest read across the computers it is on. */
export function usageByEngine(runners: Doc<"runners">[]): Partial<Record<EngineKind, EngineUsage>> {
  return Object.fromEntries(ENGINES.flatMap((kind) => {
    const readings = runners.flatMap((runner) => runner.usage?.[kind] ?? []);
    return readings.length ? [[kind, newestUsage(readings)]] : [];
  }));
}

export const liveRunners = async (ctx: QueryCtx) => (await ctx.db.query("runners").order("desc").take(20)).filter((runner) => !runner.revoked);

/**
 * Perry's runs since `since` that used the plan, newest first, each with its
 * chat and engine: those that went through, and those that failed after
 * using tokens. One refused outright (a limit hit) used nothing.
 */
async function runsSince(ctx: QueryCtx, since: number) {
  const runs = (await ctx.db.query("runs").withIndex("by_started", (q) => q.gte("startedAt", since)).order("desc").take(RUNS_READ))
    .filter((run) => run.status === "ok" || run.status === "running" || (run.usage?.totalTokens ?? 0) > 0);
  const chats = new Map<Id<"conversations">, Doc<"conversations"> | null>();
  for (const run of runs) if (!chats.has(run.conversationId)) chats.set(run.conversationId, await ctx.db.get(run.conversationId));
  return (await Promise.all(runs.map(async (run) => {
    const chat = chats.get(run.conversationId) ?? null;
    return { run, chat, engine: await engineOfRun(ctx, run, chat), tokens: run.usage?.totalTokens ?? 0 };
  }))).filter((item): item is typeof item & { engine: EngineKind } => item.engine !== undefined);
}

/** The engines Perry ran on this week. The latest runs are enough to say, and keep this light: the pet's query reruns as each reply streams. */
export async function usedEngines(ctx: QueryCtx): Promise<EngineKind[]> {
  const recent = await ctx.db.query("runs").withIndex("by_started", (q) => q.gte("startedAt", Date.now() - SHARE_MS)).order("desc").take(200);
  const used = new Set<EngineKind>();
  for (const run of recent) {
    const engine = await engineOfRun(ctx, run, labelled(run) ? null : await ctx.db.get(run.conversationId));
    if (engine) used.add(engine);
  }
  return [...used];
}

/**
 * Each engine's limits, for the chat and the pet to warn by, and the engines
 * Perry ran on this week: the pet warns only about those.
 */
export const limits = query({
  args: { key: v.string(), conversationId: v.optional(v.id("conversations")), projectId: v.optional(v.id("projects")) },
  handler: async (ctx, args): Promise<{ engines: Array<{ kind: EngineKind; usage: EngineUsage }>; used: EngineKind[] }> => {
    assertDashboardKey(args.key);
    const chat = args.conversationId ? await ctx.db.get(args.conversationId) : null;
    const runners = await liveRunners(ctx);
    const projectId = chat?.projectId ?? args.projectId;
    const project = projectId ? await ctx.db.get(projectId) : null;
    const runnerId = project?.workspace?.runnerId ?? project?.runnerId ?? chat?.codexRunnerId;
    const merged = usageByEngine(runnerId ? runners.filter(runner => runner._id === runnerId) : runners);
    return {
      engines: ENGINES.flatMap((kind) => merged[kind] ? [{ kind, usage: merged[kind] }] : []),
      used: await usedEngines(ctx),
    };
  },
});

/** For /usage: one engine's limits as last read, and Perry's share of it this week. */
export const forEngine = internalQuery({
  args: { engine: vEngine },
  handler: async (ctx, args): Promise<{ usage?: EngineUsage; timeZone?: string; share: { tokens: number; turns: number } }> => {
    const runners = await liveRunners(ctx);
    const mine = (await runsSince(ctx, Date.now() - SHARE_MS)).filter((item) => item.engine === args.engine);
    return {
      usage: usageByEngine(runners)[args.engine],
      timeZone: (await ctx.db.query("installation").first())?.timezone,
      share: { tokens: mine.reduce((sum, item) => sum + item.tokens, 0), turns: mine.length },
    };
  },
});

export type ShareItem = {
  id: Id<"conversations">;
  title: string;
  /** A chat with the owner, one with someone else, a schedule's, or a background task's. */
  kind: "chat" | "contact" | "job" | "task";
  channel: Doc<"conversations">["channel"] | "deleted";
  engines: EngineKind[];
  tokens: number;
  turns: number;
  lastAt: number;
};

export type EngineOverview = {
  kind: EngineKind;
  reportsLimits: boolean;
  note: string;
  /** What each computer last read, by its id. */
  readings: Record<Id<"runners">, EngineUsage>;
  /** Perry's use of it in the last 7 days, on every computer. */
  week: { tokens: number; turns: number };
  /** The computers whose chats it answered in those days and still does: a chat moved to another computer may have changed engine there. */
  ranOn: Id<"runners">[];
};

/** `readAt`: when each computer last read its plans. `refreshAt`: when the owner last asked for that. `week`: all of Perry's use, `items` what used the most of it. */
export type UsageOverview = { engines: EngineOverview[]; items: ShareItem[]; week: { tokens: number; turns: number }; readAt: Record<Id<"runners">, number>; refreshAt?: number };

/** Settings → Engines: what each computer read of its engines' limits, and what Perry used the most on this week. */
export const overview = query({
  args: { key: v.string() },
  handler: async (ctx, args): Promise<UsageOverview> => {
    assertDashboardKey(args.key);
    const runners = await liveRunners(ctx);
    const runs = await runsSince(ctx, Date.now() - SHARE_MS);
    const total = (some: typeof runs) => ({ tokens: some.reduce((sum, item) => sum + item.tokens, 0), turns: some.length });
    const engines = RUNNABLE_ENGINES.map((kind): EngineOverview => ({
      kind,
      reportsLimits: USAGE_REPORTS[kind].limits,
      note: USAGE_REPORTS[kind].note,
      readings: Object.fromEntries(runners.flatMap((runner) => runner.usage?.[kind] ? [[runner._id, newestUsage([runner.usage[kind]])]] : [])),
      week: total(runs.filter((item) => item.engine === kind)),
      ranOn: [...new Set(runs.flatMap(({ engine, chat }) => engine === kind && chat?.codexRunnerId && (chat.engine ?? kind) === kind ? [chat.codexRunnerId] : []))],
    }));

    const byChat = new Map<Id<"conversations">, { chat: Doc<"conversations"> | null; engines: Set<EngineKind>; tokens: number; turns: number; lastAt: number }>();
    for (const { run, chat, engine, tokens } of runs) {
      const item = byChat.get(run.conversationId) ?? { chat, engines: new Set<EngineKind>(), tokens: 0, turns: 0, lastAt: 0 };
      item.engines.add(engine);
      item.tokens += tokens;
      item.turns += 1;
      item.lastAt = Math.max(item.lastAt, run.startedAt);
      byChat.set(run.conversationId, item);
    }
    const top = [...byChat].sort(([, a], [, b]) => b.tokens - a.tokens || b.turns - a.turns).slice(0, 15);
    const items = await Promise.all(top.map(async ([id, item]): Promise<ShareItem> => {
      const chat = item.chat;
      const job = chat?.jobId ? await ctx.db.get(chat.jobId) : null;
      const task = chat?.taskId ? await ctx.db.get(chat.taskId) : null;
      const contact = chat?.contactId ? await ctx.db.get(chat.contactId) : null;
      return {
        id,
        title: job?.name ?? task?.title ?? (contact ? `Chat with ${contact.name}` : chat?.title) ?? (chat ? "Untitled chat" : "Deleted chat"),
        kind: chat?.jobId ? "job" : chat?.taskId ? "task" : chat?.contactId ? "contact" : "chat",
        channel: chat?.channel ?? "deleted",
        engines: [...item.engines],
        tokens: item.tokens,
        turns: item.turns,
        lastAt: item.lastAt,
      };
    }));
    const refreshAt = (await ctx.db.query("installation").first())?.usageRefreshAt;
    return {
      engines, items, week: total(runs),
      readAt: Object.fromEntries(runners.flatMap((runner) => runner.usageReadAt ? [[runner._id, runner.usageReadAt]] : [])),
      ...(refreshAt ? { refreshAt } : {}),
    };
  },
});
