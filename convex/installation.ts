import { clearOffer } from "./rhythm";
import { ownerText } from "./writing";
import { learnChat } from "./people";
import { v } from "convex/values";
import { ArgumentError } from "../server/validate";
import type { Doc } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { anonymousBytes } from "../lib/process-memory";
import { embedderReady } from "./lib/embed";
import { isRunnable, parseModelKey, RUNNABLE_ENGINES, type EngineKind } from "./lib/engines";
import { vAccess, vChannel, vEngine } from "./schema";
import { SHOWN_FOR_MS, vNotices } from "./lib/notices";

/**
 * Who owns this install, and how they proved it.
 *
 * Assistant is one person's assistant. Not one person per row in a users table, one
 * person per deployment: you install it, it is yours, and nobody else's data is
 * anywhere near it. This file is the whole of that idea.
 *
 * Claiming works with a pairing code rather than first-message-wins, because a
 * bot username is guessable and the window between registering the webhook and
 * sending your first message is not zero.
 */

const PAIRING_TTL_MS = 60 * 60 * 1000; // an hour, same as OpenClaw

/** Digits only, no ambiguity when read off a terminal and typed into a phone. */
function newPairingCode(): string {
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += Math.floor(Math.random() * 10).toString();
  }
  return code;
}

async function read(ctx: {
  db: { query: (t: "installation") => { unique: () => Promise<Doc<"installation"> | null> } };
}): Promise<Doc<"installation"> | null> {
  return await ctx.db.query("installation").unique();
}

/** Where getting to know each other stands; "offer" is an install from before it existed. */
export type Onboarding = "pending" | "done" | "skipped" | "offer";

/**
 * An install from before onboarding that was never used, such as one set up
 * again: nothing written about the owner, and no chat but the built-in jobs'.
 * It is as good as new, so it opens on the welcome page too.
 */
async function neverUsed(ctx: QueryCtx): Promise<boolean> {
  if (await ctx.db.query("persona").first()) return false;
  return !(await ctx.db.query("conversations").filter((q) => q.eq(q.field("jobId"), undefined)).first());
}

/** A new install's row: getting to know each other ahead, and its default engine still to be chosen. */
const fresh = () => ({ onboarding: "pending" as const, askEngine: true, createdAt: Date.now() });

/** "offer" clears it, as on an install from before: offered on the chat page, not opened. */
export const setOnboarding = internalMutation({
  args: { state: v.union(v.literal("pending"), v.literal("done"), v.literal("skipped"), v.literal("offer")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const onboarding = args.state === "offer" ? undefined : args.state;
    const install = await read(ctx);
    if (install) await ctx.db.patch(install._id, { onboarding });
    else await ctx.db.insert("installation", { ...fresh(), onboarding });
    return null;
  },
});

/** The welcome page ended (done or skipped): the Get started checklist begins, and what it keeps of the owner's own moves is kept. */
export const setGetStarted = internalMutation({
  args: { begin: v.optional(v.boolean()), dismissed: v.optional(v.boolean()), appConnected: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const install = await read(ctx);
    if (!install) return null;
    const current = install.getStarted;
    if (!current && !args.begin && !args.appConnected) return null;
    await ctx.db.patch(install._id, {
      getStarted: {
        startedAt: current?.startedAt ?? Date.now(),
        dismissed: args.dismissed ?? current?.dismissed,
        appConnected: args.appConnected ?? current?.appConnected,
      },
    });
    return null;
  },
});

export const get = internalQuery({
  args: {},
  handler: async (ctx): Promise<Doc<"installation"> | null> => {
    return await read(ctx);
  },
});

/**
 * This server's memory, for perry doctor (issue #401): resident, the anonymous part of it (Linux), V8's heap,
 * and whether the sentence model's process is up (lib/embed.ts), which holds memory of its own. Bytes.
 */
export const memory = internalAction({
  args: {},
  handler: async (): Promise<{ pid: number; rss: number; anon?: number; heapUsed: number; heapTotal: number; external: number; embedder: boolean }> => {
    const { rss, heapUsed, heapTotal, external } = process.memoryUsage();
    return { pid: process.pid, rss, anon: anonymousBytes(process.pid), heapUsed, heapTotal, external, embedder: embedderReady() };
  },
});

/** Public-facing view. Never leaks the code once claimed. */
export const status = internalQuery({
  args: {},
  handler: async (
    ctx,
  ): Promise<{
    claimed: boolean;
    ownerChannel?: string;
    ownerName?: string;
    pairingCode?: string;
    pairingExpiresAt?: number;
    onboarding: Onboarding;
    /** The Get started checklist: unset on an install that never went through the welcome page. */
    getStarted?: { dismissed: boolean; appConnected: boolean };
    /** The engine Perry uses by default, unset until the owner chooses one. */
    defaultEngine?: EngineKind;
    /** The engine for chats with other people, unset until chosen. */
    guestEngine?: EngineKind;
  }> => {
    const install = await read(ctx);
    // No row yet means setup has not finished making one: a new install, so pending.
    if (!install) return { claimed: false, onboarding: "pending" };

    const claimed = Boolean(install.claimedAt);
    // The code pairs whichever app is not paired yet, so it shows until both are.
    const open = !(install.ownerChannel === "telegram" && install.ownerExternalId) || !install.whatsappOwner;
    return {
      claimed,
      ownerChannel: install.ownerChannel,
      ownerName: install.ownerName,
      pairingCode: open ? install.pairingCode : undefined,
      pairingExpiresAt: open ? install.pairingExpiresAt : undefined,
      onboarding: install.onboarding ?? (await neverUsed(ctx) ? "pending" : "offer"),
      ...(install.getStarted ? { getStarted: { dismissed: install.getStarted.dismissed === true, appConnected: install.getStarted.appConnected === true } } : {}),
      ...(install.defaultEngine ? { defaultEngine: install.defaultEngine } : {}),
      ...(install.guestEngine ? { guestEngine: install.guestEngine } : {}),
    };
  },
});

/**
 * Make the installation row if there is none, and bring an install from
 * before forward. Perry's server calls it each time it starts: settings such
 * as the timezone, default access and the offline fallback are kept on the
 * row.
 *
 * An install from before Perry asked for a default engine is asked now: no
 * engine is picked for it. Its web chats, jobs and waiting replies that
 * ran on an engine without saying so are set to the one their own history
 * shows (a chat's session), so what already runs does not move; the rest stay
 * unset until the owner chooses. Its phone, schedule and task chats stay
 * unset, so they follow the default once the owner picks one.
 */
export const ensure = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const install = await read(ctx);
    // An owner can opt in at setup, including on an existing installation. An explicit choice in Settings always wins.
    const optIn = install?.fileOutsideCheckpoints === undefined && process.env.PERRY_FILE_OUTSIDE_CHECKPOINTS === "1";
    if (!install) await ctx.db.insert("installation", { ...fresh(), ...(optIn ? { fileOutsideCheckpoints: true } : {}) });
    else {
      if (optIn) await ctx.db.patch(install._id, { fileOutsideCheckpoints: true });
      if (!install.defaultEngine && !install.askEngine) await bringForward(ctx, install);
    }
    return null;
  },
});

/** The engine a chat has run on, from its own session: its engine session, else the Codex thread from before sessions. */
const ranOn = (chat?: Doc<"conversations"> | null): EngineKind | undefined => chat?.resume?.engine ?? (chat?.codexThreadId ? "codex" : undefined);

/** An install from before the default engine was asked for: no default is picked; its work stays on the engine its history shows. */
async function bringForward(ctx: MutationCtx, install: Doc<"installation">) {
  // The engine each chat has run on, by chat, and for a job's chat, by job.
  const ran = new Map<string, EngineKind>();
  for (const chat of await ctx.db.query("conversations").collect()) {
    const engine = ranOn(chat);
    if (!engine) continue;
    ran.set(chat._id, engine);
    if (chat.jobId) ran.set(chat.jobId, engine);
    if (!chat.engine && chat.channel === "web" && !chat.jobId && !chat.taskId && !chat.contactId) await ctx.db.patch(chat._id, { engine });
  }
  for (const job of await ctx.db.query("jobs").collect()) {
    // A model with no engine is from before engines, when every model was a Codex one: it keeps running there, as the
    // owner picked it, however the job's chat ran. Not a pick of Perry's.
    if (job.model && !job.engine) await ctx.db.patch(job._id, { engine: parseModelKey(job.model).engine ?? "codex" });
  }
  const waiting = await ctx.db.query("codexTurns").filter((q) => q.or(q.eq(q.field("status"), "queued"), q.eq(q.field("status"), "running"))).collect();
  for (const turn of waiting) {
    const engine = ran.get(turn.conversationId);
    if (engine && !turn.engine) await ctx.db.patch(turn._id, { engine });
  }
  for (const steer of await ctx.db.query("codexSteers").withIndex("by_status", (q) => q.eq("status", "pending")).collect()) {
    const engine = ran.get(steer.conversationId);
    if (engine && !steer.engine) await ctx.db.patch(steer._id, { engine });
  }
  await ctx.db.patch(install._id, { askEngine: true });
}

/** The engine Perry uses unless a chat or job picks another; unset until the owner chooses one. */
export async function defaultEngine(ctx: Parameters<typeof read>[0]): Promise<EngineKind | undefined> {
  return (await read(ctx))?.defaultEngine;
}

/** The engine the owner chose for chats with other people (it can be locked down); unset until chosen. */
export async function guestEngine(ctx: Parameters<typeof read>[0]): Promise<EngineKind | undefined> {
  return (await read(ctx))?.guestEngine;
}

/** The same, for actions (brain.ts). */
export const getDefaultEngine = internalQuery({
  args: {},
  handler: async (ctx): Promise<EngineKind | null> => (await defaultEngine(ctx)) ?? null,
});

/**
 * The engine a chat or job runs on: its own, else the owner's default. A chat
 * with someone else follows no default: its engine is the one its last turn
 * was routed to, among those that can be locked down for it (routing.forGuest).
 * Unset when there is neither: Perry asks.
 */
export async function engineFor(ctx: QueryCtx, item?: { engine?: EngineKind; contactId?: unknown; taskId?: Doc<"conversations">["taskId"] } | null): Promise<EngineKind | undefined> {
  if (item?.contactId) return item.engine;
  if (item?.engine) return item.engine;
  const task = item?.taskId ? await ctx.db.get(item.taskId) : null;
  return task?.pick?.engine ?? task?.route?.engine ?? await defaultEngine(ctx);
}

/**
 * The owner chose the engine Perry uses by default. Chats already made keep
 * theirs; new web chats, and phone, schedule and task chats without one of
 * their own, use it from their next turn.
 */
export const setDefaultEngine = internalMutation({
  args: { engine: vEngine },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!isRunnable(args.engine)) throw new Error(`${args.engine} can't run Perry yet; choose ${RUNNABLE_ENGINES.join(", ")}.`);
    const install = await read(ctx);
    if (install) await ctx.db.patch(install._id, { defaultEngine: args.engine, askEngine: undefined });
    else await ctx.db.insert("installation", { ...fresh(), defaultEngine: args.engine, askEngine: undefined });
    return null;
  },
});

/**
 * The owner chose the engine for chats with other people, or (null) went back
 * to the default engine serving them when it can be locked down. Whether the
 * engine can be locked down is checked where the runners are known
 * (dashboard.setGuestEngine); routing refuses one that cannot be anyway.
 */
export const setGuestEngine = internalMutation({
  args: { engine: v.union(vEngine, v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (args.engine && !isRunnable(args.engine)) throw new Error(`${args.engine} can't run Perry yet; choose ${RUNNABLE_ENGINES.join(", ")}.`);
    const install = await read(ctx);
    if (!install) throw new ArgumentError("Run pnpm run setup first.");
    await ctx.db.patch(install._id, { guestEngine: args.engine ?? undefined });
    // Chats with other people are routed afresh: the owner has been told once, so tell again if it stops.
    if (install.guestsStuck) await ctx.db.patch(install._id, { guestsStuck: undefined });
    return null;
  },
});

/**
 * Mint a fresh pairing code. Called by setup, and by the dashboard when the
 * code has expired or the owner wants to move Assistant to a different chat.
 */
export const startPairing = internalMutation({
  args: {},
  returns: v.object({ code: v.string(), expiresAt: v.number() }),
  handler: async (ctx) => {
    const code = newPairingCode();
    const expiresAt = Date.now() + PAIRING_TTL_MS;
    const existing = await read(ctx);

    if (existing) {
      await ctx.db.patch(existing._id, {
        pairingCode: code,
        pairingExpiresAt: expiresAt,
      });
    } else {
      await ctx.db.insert("installation", {
        ...fresh(),
        pairingCode: code,
        pairingExpiresAt: expiresAt,
      });
    }

    return { code, expiresAt };
  },
});

export type ClaimResult =
  | { outcome: "claimed"; }
  | { outcome: "already-owner" }
  | { outcome: "not-owner" }
  | { outcome: "bad-code" }
  | { outcome: "expired" }
  | { outcome: "needs-code" };

/**
 * Decide what to do with an inbound message from `externalId`.
 *
 * Returns "claimed" when this message just took ownership, "already-owner" for
 * the normal case, and everything else means do not process the message.
 */
export const authorize = internalMutation({
  args: {
    channel: vChannel,
    externalId: v.string(),
    name: v.optional(v.string()),
    text: v.string(),
  },
  handler: async (ctx, args): Promise<ClaimResult> => {
    const install = await read(ctx);

    // No install row at all means setup never ran. Refuse rather than let the
    // first stranger through.
    if (!install) return { outcome: "needs-code" };

    // Claimed through WhatsApp only: Telegram is not paired yet, and the pairing code pairs it.
    if (install.claimedAt && install.ownerExternalId) {
      const isOwner =
        install.ownerChannel === args.channel &&
        install.ownerExternalId === args.externalId;
      if (!isOwner) return { outcome: "not-owner" };
      // Kept current, and corrected on installs that stored a Telegram @username here.
      if (args.name && args.name !== install.ownerName) await ctx.db.patch(install._id, { ownerName: args.name });
      return { outcome: "already-owner" };
    }

    // Unclaimed, or claimed on WhatsApp. Look for the pairing code anywhere in
    // the message, so both "123456" and "/claim 123456" work.
    const supplied = args.text.match(/\b(\d{6})\b/)?.[1];
    if (!supplied) return { outcome: "needs-code" };

    if (!install.pairingCode || supplied !== install.pairingCode) {
      return { outcome: "bad-code" };
    }
    if (install.pairingExpiresAt && Date.now() > install.pairingExpiresAt) {
      return { outcome: "expired" };
    }

    await ctx.db.patch(install._id, {
      ownerChannel: args.channel,
      ownerExternalId: args.externalId,
      ownerName: args.name,
      claimedAt: install.claimedAt ?? Date.now(),
      pairingCode: undefined,
      pairingExpiresAt: undefined,
    });

    return { outcome: "claimed" };
  },
});

/** Whether approval requests also go to the owner on Telegram. */
export const setTelegramApprovals = internalMutation({
  args: { enabled: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const install = await read(ctx);
    if (!install) return null;
    await ctx.db.patch(install._id, { telegramApprovals: args.enabled });
    return null;
  },
});

/**
 * The access a new chat starts with. Read when a chat is created, so changing
 * it leaves existing chats as they are. Job chats never take it: a job runs
 * supervised unless its chat is set otherwise.
 */
export async function defaultAccess(ctx: Parameters<typeof read>[0]): Promise<"supervised" | "auto" | "full"> {
  return (await read(ctx))?.defaultAccess ?? "supervised";
}

export const setDefaultAccess = internalMutation({
  args: { access: vAccess },
  returns: v.null(),
  handler: async (ctx, args) => {
    const install = await read(ctx);
    if (!install) throw new Error("Run pnpm run setup first.");
    await ctx.db.patch(install._id, { defaultAccess: args.access });
    return null;
  },
});

/** The owner wrote to Perry, anywhere: what Perry sent before now is not being ignored (notify.ts). */
export const ownerWrote = internalMutation({
  args: { text: v.optional(v.string()), skipAnswerDefaults: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const install = await read(ctx);
    if (args.text) await ownerText(ctx, args.text, args.skipAnswerDefaults);
    if (install?.learnPeople !== false && args.text) await learnChat(ctx, args.text);
    if (install) await ctx.db.patch(install._id, { ownerWroteAt: Date.now() });
    return null;
  },
});

/** Quiet hours and the day's limit for Perry's own messages, from Settings → Notifications (notify.ts). Unset turns one off. */
export const setManners = internalMutation({
  args: { quietHours: v.optional(v.object({ start: v.string(), end: v.string() })), dailyLimit: v.optional(v.number()), setting: v.optional(v.union(v.literal("quietHours"), v.literal("dailyLimit"))) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const install = await read(ctx);
    if (!install) throw new ArgumentError("Run pnpm run setup first.");
    const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (args.quietHours && (!clock.test(args.quietHours.start) || !clock.test(args.quietHours.end))) throw new ArgumentError("Quiet hours are two times, like 22:00 and 07:00.");
    if (args.quietHours && args.quietHours.start === args.quietHours.end) throw new ArgumentError("Quiet hours need to start and end at different times.");
    if (args.dailyLimit !== undefined && (!Number.isInteger(args.dailyLimit) || args.dailyLimit < 1 || args.dailyLimit > 100)) throw new ArgumentError("The daily limit is a whole number from 1 to 100.");
    if ((args.setting === "quietHours" && args.dailyLimit !== undefined) || (args.setting === "dailyLimit" && args.quietHours !== undefined)) throw new ArgumentError("Save quiet hours and the daily limit separately.");
    if (args.setting !== "dailyLimit") await clearOffer(ctx);
    // Existing callers replace both settings; individual controls patch only their own field.
    await ctx.db.patch(install._id, args.setting === "quietHours" ? { quietHours: args.quietHours }
      : args.setting === "dailyLimit" ? { dailyLimit: args.dailyLimit }
      : { quietHours: args.quietHours, dailyLimit: args.dailyLimit });
    return null;
  },
});

/** Which of Perry's own notices may speak, and whether quiet hours let an urgent one through (lib/notices.ts). Those named change; the rest stay. */
export const setNotices = internalMutation({
  args: { notices: v.optional(vNotices), quietImportant: v.optional(v.boolean()), briefAt: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const install = await read(ctx);
    if (!install) throw new ArgumentError("Run pnpm run setup first.");
    // Withdraw a waiting phone push and the visible card as soon as the owner switches recaps off.
    if (args.notices?.recap === false) {
      const recent = ctx.db.query("sent").withIndex("by_notice", q => q.eq("noticeClass", "recap").gte("createdAt", Date.now() - SHOWN_FOR_MS.recap)).collect();
      for (const row of await recent) if (!row.dismissedAt) await ctx.db.patch(row._id, { dismissedAt: Date.now() });
    }
    if (args.briefAt !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(args.briefAt)) throw new ArgumentError("The daily brief goes at a time like 08:00.");
    await ctx.db.patch(install._id, {
      ...(args.briefAt !== undefined ? { briefAt: args.briefAt } : {}),
      ...(args.notices ? { notices: { ...install.notices, ...args.notices } } : {}),
      ...(args.quietImportant !== undefined ? { quietImportant: args.quietImportant } : {}),
    });
    return null;
  },
});

/** Hand Assistant to a different chat, or to a different person entirely. */
export const unclaim = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const install = await read(ctx);
    if (!install) return null;

    await ctx.db.patch(install._id, {
      ownerChannel: undefined,
      ownerExternalId: undefined,
      ownerName: undefined,
      // Still claimed while the owner is known on WhatsApp.
      claimedAt: install.whatsappOwner ? install.claimedAt : undefined,
    });
    return null;
  },
});
