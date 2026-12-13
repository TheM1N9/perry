import { observe } from "./rhythm";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, mutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import { assertDashboardKey } from "./lib/auth";
import { fcmConfigured, sendAndroidData, sendFcm } from "../server/fcm";
import { pushReceipts, sendPush, type PushMessage } from "../server/push";
import { ArgumentError } from "../server/validate";

/**
 * Push notifications to the phone app (C10): the tokens phones register, what
 * each phone wants to hear, and getting a message to Expo (an iPhone), or to
 * Firebase Cloud Messaging directly (an Android phone, server/fcm.ts), retried
 * while it cannot be reached, with Expo's receipt read later so a phone that is
 * gone is forgotten (Firebase says so at once). What is pushed, and when it may be, is decided in notify.ts.
 *
 * Tokens are kept on this computer alone (server/sync/core.ts), so only the
 * Perry a phone registered with ever pushes to it. Every later step is
 * scheduled at most a minute ahead, which keeps it on this computer too
 * (server/runtime.ts, SHORT_SCHEDULE_MS).
 *
 * A device's own calls come with `device` set to it by the server
 * (server/devices.ts).
 */

/** What may be pushed (C11), and the setting on the phone that turns each off. */
export const PUSH_KINDS = ["approval", "question", "reply", "todo", "meeting", "health", "news", "headsup", "brief"] as const;
export type PushKind = (typeof PUSH_KINDS)[number];
export const vPushKind = v.union(v.literal("approval"), v.literal("question"), v.literal("reply"), v.literal("todo"), v.literal("meeting"), v.literal("health"), v.literal("news"), v.literal("headsup"), v.literal("brief"));
const PREF = { approval: "approvals", question: "questions", reply: "replies", todo: "todos", meeting: "meetings", health: "health", news: "news", headsup: "headsUps", brief: "briefs" } as const;

const vPrefs = v.object({
  approvals: v.optional(v.boolean()), questions: v.optional(v.boolean()), replies: v.optional(v.boolean()),
  todos: v.optional(v.boolean()), meetings: v.optional(v.boolean()), health: v.optional(v.boolean()), news: v.optional(v.boolean()), headsUps: v.optional(v.boolean()), briefs: v.optional(v.boolean()), previews: v.optional(v.boolean()), alsoChannels: v.optional(v.boolean()),
});
export type PushPrefs = Required<NonNullable<Doc<"petDevices">["notify"]>>;
/** Missing means on, except sending to Telegram or WhatsApp as well. */
const prefsOf = (device: Doc<"petDevices">): PushPrefs => ({
  approvals: true, questions: true, replies: true, todos: true, meetings: true, health: true, news: true, headsUps: true, briefs: true, previews: true, alsoChannels: false, ...device.notify,
});

/** Failed sends in a row after which a token no longer stands in for Telegram or WhatsApp. It is still tried. */
const FAILING = 5;
/** Wait before each further try while Expo cannot be reached; then the message is given up. */
const RETRY_MS = [30_000, 2 * 60_000, 10 * 60_000];
/** Expo's advice: ask for a receipt 15 minutes after sending. */
const RECEIPT_MS = () => Number(process.env.PERRY_EXPO_RECEIPT_MS) || 15 * 60_000;
/**
 * Synced with other computers, a later step is scheduled at most this far ahead, so it stays on this computer, which
 * has the tokens (server/runtime.ts, SHORT_SCHEDULE_MS). Alone, it is scheduled for when it is due: one wakeup for a
 * receipt 15 minutes out, not a chain of fifteen.
 */
const STEP_MS = 60_000;
const step = (ms: number) => (globalThis as { __perrySync?: { enabled(): boolean } }).__perrySync?.enabled() ? Math.min(ms, STEP_MS) : ms;
/** Without this, a desk is idle: no input in the dashboard or at a pet's computer for this long (E48). */
export const DESK_ACTIVE_MS = 2 * 60_000;

export type Recipient = { token: string; prefs: PushPrefs; working: boolean };

/** The paired phones that take this kind of notification. A removed phone is not among them, whatever tokens are left. */
export async function recipientsFor(ctx: QueryCtx, kind: PushKind): Promise<Recipient[]> {
  const found: Recipient[] = [];
  for (const row of await ctx.db.query("pushTokens").collect()) {
    const device = await ctx.db.get(row.device);
    if (device?.kind !== "phone") continue;
    const prefs = prefsOf(device);
    if (prefs[PREF[kind]]) found.push({ token: row.token, prefs, working: row.failures < FAILING });
  }
  return found;
}

/**
 * Whether push stands in for Telegram and WhatsApp for this kind: a phone
 * takes it and its pushes get through, and none asks for both.
 */
export async function pushReplaces(ctx: QueryCtx, kind: PushKind): Promise<boolean> {
  const recipients = await recipientsFor(ctx, kind);
  return recipients.some((recipient) => recipient.working) && !recipients.some((recipient) => recipient.prefs.alsoChannels);
}

export const replaces = internalQuery({
  args: { kind: vPushKind },
  returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => await pushReplaces(ctx, args.kind),
});

// --- The phone's own calls ---------------------------------------------------------------------------

const TOKEN = /^Expo(nent)?PushToken\[[^\]\s]{1,200}\]$/;
/** An Android phone's own Firebase token: an instance id, a colon, and a long key. */
const FCM_TOKEN = /^[\w-]{8,200}:[\w-]{40,4000}$/;

async function phone(ctx: QueryCtx, id: Id<"petDevices"> | undefined): Promise<Doc<"petDevices">> {
  const device = id ? await ctx.db.get(id) : null;
  if (device?.kind !== "phone") throw new ArgumentError("Only a paired phone gets push notifications.");
  return device;
}

const tokensOf = (ctx: MutationCtx, device: Id<"petDevices">) => ctx.db.query("pushTokens").withIndex("by_device", (q) => q.eq("device", device)).collect();

/**
 * A phone saying where to push to, on each launch (E41): one token a phone,
 * and a token one phone's. Answers with what that phone wants to hear.
 */
export const register = mutation({
  args: { key: v.string(), device: v.optional(v.id("petDevices")), token: v.string(), platform: v.string() },
  handler: async (ctx, args): Promise<{ notify: PushPrefs; sending: boolean }> => {
    assertDashboardKey(args.key);
    const device = await phone(ctx, args.device);
    const platform = args.platform.trim().slice(0, 40);
    // An Android phone's own token goes straight to Firebase; any other is Expo's.
    const provider = platform === "android" && FCM_TOKEN.test(args.token) && !TOKEN.test(args.token) ? "fcm" as const : "expo" as const;
    if (provider === "expo" && !TOKEN.test(args.token)) throw new ArgumentError("That is not a push token.");
    // Nothing to push an Android phone with: no token is kept (it would stand in for Telegram or WhatsApp), and the phone is told.
    if (provider === "fcm" && !fcmConfigured()) {
      for (const row of await tokensOf(ctx, device._id)) await ctx.db.delete(row._id);
      return { notify: prefsOf(device), sending: false };
    }
    const same = await ctx.db.query("pushTokens").withIndex("by_token", (q) => q.eq("token", args.token)).collect();
    const kept = same.find((row) => row.device === device._id);
    for (const row of [...same, ...await tokensOf(ctx, device._id)]) {
      if (row._id !== kept?._id && await ctx.db.get(row._id)) await ctx.db.delete(row._id);
    }
    if (!kept) await ctx.db.insert("pushTokens", { device: device._id, provider, token: args.token, platform, createdAt: Date.now(), failures: 0 });
    else if (kept.failures || kept.platform !== platform) await ctx.db.patch(kept._id, { platform, failures: 0 });
    // `sending`: whether this computer can push to that phone (an Android phone needs the key in server/fcm.ts).
    return { notify: prefsOf(device), sending: provider === "expo" || fcmConfigured() };
  },
});

export const unregister = mutation({
  args: { key: v.string(), device: v.optional(v.id("petDevices")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const device = await phone(ctx, args.device);
    for (const row of await tokensOf(ctx, device._id)) await ctx.db.delete(row._id);
    // Live Activities have a permission of their own: only the follow ends here (forgetActivity, when the phone is unpaired).
    for (const row of await ctx.db.query("liveActivities").withIndex("by_device", (q) => q.eq("device", device._id)).collect()) {
      await ctx.db.patch(row._id, { follows: undefined, token: undefined, startedAt: undefined, lastPushAt: undefined, lastSaid: undefined, scheduled: undefined });
    }
    return null;
  },
});

// --- The Live Activity of a running reply (liveActivity.ts) --------------------------------------------

const HEX = /^[0-9a-f]{32,400}$/i;

/** This phone's row for it, made when it has none. */
async function activityRow(ctx: MutationCtx, device: Id<"petDevices">): Promise<Doc<"liveActivities">> {
  const found = await ctx.db.query("liveActivities").withIndex("by_device", (q) => q.eq("device", device)).collect();
  // One a phone: any other is left from a race and goes.
  for (const extra of found.slice(1)) await ctx.db.delete(extra._id);
  if (found[0]) return found[0];
  return (await ctx.db.get(await ctx.db.insert("liveActivities", { device })))!;
}

/** The phone is unpaired: nothing of its Live Activity is kept, the token for starting one with it. */
export const forgetActivity = mutation({
  args: { key: v.string(), device: v.optional(v.id("petDevices")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const device = await phone(ctx, args.device);
    for (const row of await ctx.db.query("liveActivities").withIndex("by_device", (q) => q.eq("device", device._id)).collect()) await ctx.db.delete(row._id);
    return null;
  },
});

/** The system's token for starting the activity by push, once it has one and whenever it changes: one a phone. */
export const setActivityStartToken = mutation({
  args: { key: v.string(), device: v.optional(v.id("petDevices")), token: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const device = await phone(ctx, args.device);
    if (!HEX.test(args.token)) throw new ArgumentError("That is not a Live Activity token.");
    await ctx.db.patch((await activityRow(ctx, device._id))._id, { startToken: args.token });
    return null;
  },
});

/** The chat the owner just sent a message in from this phone: the one whose reply the activity follows. A new one replaces the old. */
export const followActivityChat = mutation({
  args: { key: v.string(), device: v.optional(v.id("petDevices")), chatId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const device = await phone(ctx, args.device);
    const chat = ctx.db.normalizeId("conversations", args.chatId);
    if (!chat) throw new ArgumentError("That is not a chat.");
    const row = await activityRow(ctx, device._id);
    if (row.follows !== chat) await ctx.db.patch(row._id, { follows: chat, token: undefined, startedAt: undefined, lastPushAt: undefined, lastSaid: undefined, scheduled: undefined });
    return null;
  },
});

/** Whether the app is away from that chat (in the background, or on another screen). Back at it, the activity is taken down. */
export const setActivityAway = mutation({
  args: { key: v.string(), device: v.optional(v.id("petDevices")), away: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const device = await phone(ctx, args.device);
    const row = await activityRow(ctx, device._id);
    if (row.away === args.away) return null;
    await ctx.db.patch(row._id, { away: args.away });
    if (!args.away && row.token) await ctx.scheduler.runAfter(0, internal.liveActivity.deliver, { id: row._id, end: { state: "gone", step: "" } });
    return null;
  },
});

/** The system's token for the activity shown for a chat's reply; a new one replaces what was there. */
export const setActivityToken = mutation({
  args: { key: v.string(), device: v.optional(v.id("petDevices")), chatId: v.string(), token: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const device = await phone(ctx, args.device);
    const chat = ctx.db.normalizeId("conversations", args.chatId);
    if (!chat || !HEX.test(args.token)) throw new ArgumentError("That is not a Live Activity token.");
    const row = await activityRow(ctx, device._id);
    await ctx.db.patch(row._id, { follows: chat, token: args.token, ...(row.token === args.token ? {} : { lastSaid: undefined }) });
    return null;
  },
});

/** The activity ended on the phone: its token goes, and the chat is no longer followed. */
export const clearActivityToken = mutation({
  args: { key: v.string(), device: v.optional(v.id("petDevices")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const device = await phone(ctx, args.device);
    const row = await activityRow(ctx, device._id);
    await ctx.db.patch(row._id, { follows: undefined, token: undefined, startedAt: undefined, lastPushAt: undefined, lastSaid: undefined, scheduled: undefined });
    return null;
  },
});

/** The phone's notification settings: those named are changed, the rest stay. Answers with all of them. */
export const setPrefs = mutation({
  args: { key: v.string(), device: v.optional(v.id("petDevices")), notify: vPrefs },
  handler: async (ctx, args): Promise<{ notify: PushPrefs }> => {
    assertDashboardKey(args.key);
    const device = await phone(ctx, args.device);
    const notify = { ...device.notify, ...args.notify };
    await ctx.db.patch(device._id, { notify });
    return { notify: prefsOf({ ...device, notify }) };
  },
});

// --- At the desk -------------------------------------------------------------------------------------

/** When the owner last used a dashboard. A moment's fact, so it is not stored: a restart forgets it. */
const desk = globalThis as { __perryDeskAt?: number };

/** The dashboard saying the owner is using it (components/dashboard/shell.tsx). A phone's view of it is not a desk. */
export const active = mutation({
  args: { key: v.string(), device: v.optional(v.id("petDevices")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    if (args.device && (await ctx.db.get(args.device))?.kind === "phone") return null;
    desk.__perryDeskAt = Date.now();
    await observe(ctx, "dashboard");
    return null;
  },
});

export const deskUsedAt = () => desk.__perryDeskAt ?? 0;

// --- Sending ------------------------------------------------------------------------------------------

const vMessage = v.object({
  to: v.string(), title: v.string(), body: v.string(), data: v.record(v.string(), v.string()),
  collapseId: v.string(), tag: v.string(), threadId: v.string(), categoryId: v.optional(v.string()),
  priority: v.optional(v.union(v.literal("default"), v.literal("normal"), v.literal("high"))),
  sound: v.optional(v.literal("default")),
  interruptionLevel: v.optional(v.union(v.literal("passive"), v.literal("active"))),
  ttl: v.optional(v.number()),
});
const vSend = {
  messages: v.array(vMessage),
  /** What it is about, so a retry is dropped once there is nothing to say. */
  item: v.optional(v.object({ kind: vPushKind, id: v.string(), askedAt: v.number() })),
  attempt: v.number(),
  notBefore: v.optional(v.number()),
};
const vTickets = v.array(v.object({ id: v.string(), token: v.string() }));

/** Still registered, to a phone still paired, and who sends to it. */
export const live = internalQuery({
  args: { tokens: v.array(v.string()) },
  returns: v.array(v.object({ token: v.string(), provider: v.union(v.literal("expo"), v.literal("fcm")) })),
  handler: async (ctx, args) => {
    const found: { token: string; provider: "expo" | "fcm" }[] = [];
    for (const token of args.tokens) {
      const row = await ctx.db.query("pushTokens").withIndex("by_token", (q) => q.eq("token", token)).first();
      if (row && await ctx.db.get(row.device)) found.push({ token, provider: row.provider });
    }
    return found;
  },
});

/** What Expo said of each token: taken, failed, or its phone gone, and the token with it (E42). */
export const outcome = internalMutation({
  args: { results: v.array(v.object({ token: v.string(), result: v.union(v.literal("ok"), v.literal("failed"), v.literal("gone")) })) },
  returns: v.null(),
  handler: async (ctx, args) => {
    for (const { token, result } of args.results) {
      for (const row of await ctx.db.query("pushTokens").withIndex("by_token", (q) => q.eq("token", token)).collect()) {
        if (result === "gone") await ctx.db.delete(row._id);
        else if (result === "ok") await ctx.db.patch(row._id, { lastOkAt: Date.now(), failures: 0 });
        else await ctx.db.patch(row._id, { failures: row.failures + 1 });
      }
    }
    return null;
  },
});

const resultFor = (error: string) => error === "DeviceNotRegistered" ? "gone" as const : "failed" as const;

export const send = internalAction({
  args: vSend,
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const wait = (args.notBefore ?? 0) - Date.now();
    if (wait > 0) {
      await ctx.scheduler.runAfter(step(wait), internal.push.send, args);
      return null;
    }
    // Answered or seen while it waited to be tried again: say nothing.
    if (args.attempt && args.item && !(await ctx.runQuery(internal.notify.stillToSay, args.item))) return null;
    const registered = new Map((await ctx.runQuery(internal.push.live, { tokens: args.messages.map((message) => message.to) })).map((row) => [row.token, row.provider]));
    const messages: PushMessage[] = args.messages.filter((message) => registered.has(message.to));
    if (!messages.length) return null;
    // Android phones are sent to by Firebase itself, the rest through Expo; the results are put back in the order of the messages.
    const direct = messages.filter((message) => registered.get(message.to) === "fcm");
    const [fromFcm, fromExpo] = await Promise.all([direct.length ? sendFcm(direct) : [], sendPush(messages.filter((message) => registered.get(message.to) !== "fcm"))]);
    const results = messages.map((message) => (registered.get(message.to) === "fcm" ? fromFcm : fromExpo).shift()!);
    await ctx.runMutation(internal.push.outcome, {
      results: results.map((result, index) => ({ token: messages[index].to, result: result.status === "ok" ? "ok" as const : resultFor(result.error) })),
    });
    const tickets = results.flatMap((result, index) => result.status === "ok" && result.id ? [{ id: result.id, token: messages[index].to }] : []);
    if (tickets.length) await ctx.scheduler.runAfter(step(RECEIPT_MS()), internal.push.receipts, { tickets, notBefore: Date.now() + RECEIPT_MS(), attempt: 0 });
    const failed = results.find((result) => result.status !== "ok");
    if (failed) console.warn(`[perry] push: ${failed.error}`);
    const again = messages.filter((_, index) => results[index].status === "retry");
    if (again.length && args.attempt < RETRY_MS.length) {
      const delay = RETRY_MS[args.attempt];
      await ctx.scheduler.runAfter(step(delay), internal.push.send, { ...args, messages: again, attempt: args.attempt + 1, notBefore: Date.now() + delay });
    }
    return null;
  },
});

export const receipts = internalAction({
  args: { tickets: vTickets, notBefore: v.number(), attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const wait = args.notBefore - Date.now();
    if (wait > 0) {
      await ctx.scheduler.runAfter(step(wait), internal.push.receipts, args);
      return null;
    }
    const found = await pushReceipts(args.tickets.map((ticket) => ticket.id));
    const results = args.tickets.flatMap((ticket) => {
      const receipt = found?.[ticket.id];
      // An accepted message was already counted; only a refusal says something new.
      return receipt && receipt.status !== "ok" ? [{ token: ticket.token, result: resultFor(receipt.error) }] : [];
    });
    if (results.length) {
      console.warn(`[perry] push: ${results.length} not delivered, going by Expo's receipts.`);
      await ctx.runMutation(internal.push.outcome, { results });
    }
    // Not there yet, or Expo out of reach: asked again later, a few times. Expo keeps them a day.
    const missing = args.tickets.filter((ticket) => !found?.[ticket.id]);
    if (missing.length && args.attempt < RETRY_MS.length) {
      const delay = Math.min(RECEIPT_MS(), RETRY_MS[args.attempt]);
      await ctx.scheduler.runAfter(step(delay), internal.push.receipts, { tickets: missing, notBefore: Date.now() + delay, attempt: args.attempt + 1 });
    }
    return null;
  },
});

// --- Data to an Android phone ---------------------------------------------------------------------------

/**
 * What the app on an Android phone is told with no notification of its own: the hook for a chat's or a recording's live
 * notification, which the app updates itself. Sends `data` (strings) to each Firebase token of that phone, at most the
 * newest per `collapseKey` while it is off; `high` wakes a sleeping phone, so a change of state, not every step. A token
 * Google no longer knows is dropped (server/fcm.ts). Nothing happens for an iPhone, or without the service account key.
 */
export const sendData = internalAction({
  args: { device: v.id("petDevices"), data: v.record(v.string(), v.string()), collapseKey: v.optional(v.string()), ttl: v.optional(v.number()), high: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const tokens = await ctx.runQuery(internal.push.fcmTokensOf, { device: args.device });
    const results: { token: string; result: "ok" | "failed" | "gone" }[] = [];
    for (const token of tokens) {
      const sent = await sendAndroidData(token, args.data, { ...(args.collapseKey ? { collapseKey: args.collapseKey } : {}), ...(args.ttl ? { ttl: args.ttl } : {}), ...(args.high ? { high: true } : {}) });
      if (sent === "gone") results.push({ token, result: "gone" });
      else if (sent === "ok") results.push({ token, result: "ok" });
    }
    if (results.length) await ctx.runMutation(internal.push.outcome, { results });
    return null;
  },
});

export const fcmTokensOf = internalQuery({
  args: { device: v.id("petDevices") },
  returns: v.array(v.string()),
  handler: async (ctx, args): Promise<string[]> =>
    (await ctx.db.query("pushTokens").withIndex("by_device", (q) => q.eq("device", args.device)).collect()).filter((row) => row.provider === "fcm").map((row) => row.token),
});
