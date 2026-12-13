import { nextBreak, rank } from "./rhythm";
import { v } from "convex/values";
import { readFile, stat } from "node:fs/promises";
import { internal } from "./_generated/api";
import { petActiveAt } from "./lib/petLiveness";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { APPROVAL_TTL_MS, asker, ASK, BRAIN_TTL_MS, ESCALATE_MS, isPendingForOwner } from "./approvals";
import { DESK_ACTIVE_MS, deskUsedAt, recipientsFor, vPushKind, type PushKind, type Recipient } from "./push";
import { questionWaiting } from "./questions";
import { inCall, runningPets } from "./todos";
import { collapseOf, NOTICE, noticeLive, noticeSaid, PUSH, noticeOn, NOTICE_TITLE, topicName, URGENT, vNoticeActions, vNoticeClass, vRecap, type NoticeClass } from "./lib/notices";
import { hide, savedValues } from "./vault";
import type { PushMessage } from "../server/push";
import { loadConversation } from "./brain";
import { targetOf, type Target } from "./channels";
import { ownerClock, timezoneOf } from "./jobs";
import { saveMessages } from "./lib/agent";
import { sendButtons, sendFile, sendMessage, TelegramError, UPLOAD_LIMIT } from "./lib/telegram";
import { queueText } from "./whatsapp";
import { startOfDay } from "./lib/calendar";
import { decisionActive, vDecisionReview, type DecisionReviewResult } from "./taskDecisions";
import { isLocalAttachment } from "./library";
import { clip } from "./lib/plain";

/**
 * Assistant speaking first.
 *
 * Everything proactive goes through here, so there is exactly one place that
 * decides whether an unprompted message is allowed to leave, and where to:
 * back to the conversation it came from (origin), else the owner's messaging
 * channel (channels.ts). A messaging app needs an owner who claimed this
 * install; a web chat is behind the dashboard key already.
 *
 * And one place for the manners (issue #107), so being told things stays
 * worth reading, as ChatGPT Pulse was not:
 *   - In quiet hours, and past the day's limit, a message for the phone waits,
 *     and goes out with whatever else waited, as one message, once it may.
 *     Due reminders always go; a web chat buzzes nothing, so it never waits.
 *   - A job or watch the owner keeps ignoring (three of its messages since
 *     they last wrote) gets one offer to pause it, which the next turn knows.
 *
 * The phone app is a target too, by push (at the end of this file): what
 * waits on the owner or finished while they were not looking.
 */

type Buttons = Array<Array<{ text: string; data: string }>>;
const vButtons = v.array(v.array(v.object({ text: v.string(), data: v.string() })));
const vFrom = v.object({ kind: v.union(v.literal("job"), v.literal("watch"), v.literal("reminder")), id: v.optional(v.string()), name: v.optional(v.string()) });

const vRow = {
  breakAt: v.optional(v.number()),
  noticeId: v.optional(v.id("sent")),
  noticeClass: v.optional(vNoticeClass),
  expiresAt: v.optional(v.number()),
  jobTurnId: v.optional(v.id("codexTurns")),
  attachmentIds: v.optional(v.array(v.id("chatAttachments"))),
  taskDecision: v.optional(v.object({ taskId: v.id("tasks"), version: v.string(), turnId: v.optional(v.id("codexTurns")) })),
  from: v.union(v.literal("job"), v.literal("watch"), v.literal("reminder"), v.literal("offer"), v.literal("other")),
  fromId: v.optional(v.string()),
  name: v.optional(v.string()),
  text: v.string(),
  origin: v.optional(v.id("conversations")),
  channel: v.union(v.literal("web"), v.literal("telegram"), v.literal("whatsapp")),
  buttons: v.optional(vButtons),
  recipient: v.optional(v.string()),
};

/** Messages from one job or watch, unanswered, before Perry offers to pause it. */
const IGNORED_AFTER = 3;

export const deliver = internalAction({
  args: {
    jobTurnId: v.optional(v.id("codexTurns")),
    attachmentIds: v.optional(v.array(v.id("chatAttachments"))),
    text: v.string(),
    /** The conversation this came from: a job's chat, or the chat a job or watch was set up in. */
    origin: v.optional(v.id("conversations")),
    /** Buttons under it on Telegram, as plain text; the other channels have none and get the text alone. */
    buttons: v.optional(vButtons),
    /** What sent it: a job or watch (whose manners are kept), or a reminder (which always goes). */
    from: v.optional(vFrom),
    /** A heartbeat finding becomes an alert only once accepted for delivery. */
    heartbeatAlert: v.optional(v.string()),
  },
  returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => {
    // A due to-do goes to the phone app too; where push stands in for Telegram and WhatsApp, to it alone (C11).
    if (args.from?.kind === "reminder" && args.from.id) {
      await ctx.runMutation(internal.notify.app, { kind: "todo", id: args.from.id, askedAt: Date.now() });
      if (await ctx.runQuery(internal.push.replaces, { kind: "todo" })) return true;
    }
    const target: Target | null = await ctx.runQuery(internal.channels.target, { conversationId: args.origin });
    // A web-only owner reads it on the dashboard, in the job's own chat.
    if (!target) return false;
    const row = {
      ...(args.jobTurnId ? { jobTurnId: args.jobTurnId } : {}),
      ...(args.attachmentIds?.length ? { attachmentIds: args.attachmentIds } : {}),
      from: args.from?.kind ?? ("other" as const),
      ...(args.from?.id ? { fromId: args.from.id } : {}),
      ...(args.from?.name ? { name: args.from.name } : {}),
      text: args.text,
      ...(args.origin ? { origin: args.origin } : {}),
      channel: target.channel,
      ...(target.channel !== "web" ? { recipient: target.externalId } : {}),
      ...(args.buttons ? { buttons: args.buttons } : {}),
    };
    // Whether it may go now is decided and its place taken in one step: messages ready at once (three
    // jobs finishing together) are each counted against the day's limit, not all let through.
    const admitted: { id: Id<"sent">; held: boolean; duplicate?: boolean } = await ctx.runMutation(internal.notify.admit, { ...row, keepsRules: target.channel !== "web" && args.from?.kind !== "reminder" });
    if (admitted.duplicate) return true;
    const outcome = admitted.held ? "held" : await send(ctx, target, args.text, args.buttons, [admitted.id]);
    if (outcome === "failed") return false;
    if (args.heartbeatAlert) await ctx.runMutation(internal.memories.noteAlert, { text: args.heartbeatAlert, at: ownerClock(await ctx.runQuery(internal.jobs.ownerTimezone, {})) });
    if (outcome === "delivered" && (args.from?.kind === "job" || args.from?.kind === "watch") && args.from.id) await offerPause(ctx, target, args.origin, args.from);
    return true;
  },
});

/** Only an explicit Heartbeat judgment admits a follow-up; a clock alone never sends one. */
export const reviewDecision = internalAction({
  args: vDecisionReview,
  handler: async (ctx, args): Promise<DecisionReviewResult> => {
    if (args.action !== "notify") {
      await ctx.runMutation(internal.taskDecisions.review, args);
      return { status: args.action === "wait" ? "waiting" : "stopped" };
    }
    const task = await ctx.runQuery(internal.tasks.get, { id: args.id });
    if (!task) throw new Error("That task no longer exists.");
    let target: Target | null = await ctx.runQuery(internal.channels.target, {});
    let origin: Id<"conversations"> | undefined;
    if (!target) {
      origin = task.origin ?? task.conversationId;
      target = origin ? await ctx.runQuery(internal.channels.target, { conversationId: origin }) : null;
    }
    if (!target) throw new Error("No owner channel is available. Leave the decision waiting in Work.");
    const reviewed = await ctx.runMutation(internal.taskDecisions.review, { ...args, channel: target.channel, ...(origin ? { origin } : {}), ...(target.channel !== "web" ? { recipient: target.externalId } : {}) });
    if (!("receipt" in reviewed)) return reviewed;
    const { receipt } = reviewed;
    if (receipt.held) return { status: "queued" };
    return { status: await send(ctx, target, receipt.text, receipt.buttons, [receipt.id]) };
  },
});

/** The phone push that carries each class of notice, where it has one. */
const NOTICE_PUSH: Partial<Record<NoticeClass, PushKind>> = { health: "health", news: "news", headsUp: "headsup", brief: "brief", recap: "brief" };
export { noticeSaid };

/**
 * The one way Perry raises something on his own that is not a heartbeat finding, a job's result or a reminder
 * (issue #595). `key` names the state it is about ("engine:codex:signed-out"), so what is said once for a state
 * is not said again for it, from any computer, until the key is another (a later outage has another key); it is
 * remembered for two weeks. `topic` names what a later notice replaces on the phone.
 *
 * It is skipped, and not remembered, while that class is switched off in Settings or Perry is paused. Otherwise
 * it goes to the phone app where its class has push, and to the owner's messaging app unless the phone stands
 * in for it (`pushReplaces`), so one thing is never said on both. Quiet hours and calls hold it, as lib/notices.ts
 * says, and it is not counted against the day's limit. Answers whether it was raised now.
 */
export const notice = internalAction({
  args: { kind: vNoticeClass, recap: v.optional(vRecap), key: v.string(), text: v.string(), topic: v.optional(v.string()), actions: v.optional(vNoticeActions), expiresAt: v.optional(v.number()) },
  returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => {
    const recorded: { id: Id<"sent">; breakAt?: number; quiet: boolean } | null = await ctx.runMutation(internal.notify.recordNotice, args);
    if (!recorded) return false;
    if (recorded.quiet) return true;
    const push = NOTICE_PUSH[args.kind];
    if (push) {
      await ctx.runMutation(internal.notify.app, { kind: push, id: recorded.id, askedAt: Date.now() });
      // The weekly recap stays in Perry, even with a messaging channel paired.
      if (args.kind === "recap" || await ctx.runQuery(internal.push.replaces, { kind: push })) return true;
    }
    const target: Target | null = await ctx.runQuery(internal.channels.target, {});
    if (!target) return true;
    const admitted: { id: Id<"sent">; held: boolean } = await ctx.runMutation(internal.notify.admit, {
      from: "other", text: args.text, noticeClass: args.kind, channel: target.channel, ...(args.topic ? { name: topicName(args.topic) } : {}), ...(args.expiresAt ? { expiresAt: args.expiresAt } : {}),
      ...(recorded.breakAt ? { noticeId: recorded.id, breakAt: recorded.breakAt } : {}),
      ...(target.channel !== "web" ? { recipient: target.externalId } : {}), keepsRules: target.channel !== "web",
    });
    if (!admitted.held) await send(ctx, target, args.text, undefined, [admitted.id]);
    return true;
  },
});

/** Makes the notice's record, and with it the dedupe: null when it is off, Perry is paused, or this key was said. */
export const recordNotice = internalMutation({
  args: { kind: vNoticeClass, recap: v.optional(vRecap), key: v.string(), text: v.string(), topic: v.optional(v.string()), actions: v.optional(vNoticeActions), expiresAt: v.optional(v.number()) },
  returns: v.union(v.object({ id: v.id("sent"), breakAt: v.optional(v.number()), quiet: v.boolean() }), v.null()),
  handler: async (ctx, args) => {
    if (!args.key.trim() || args.key.length > 200) throw new Error("A notice needs a key of 1 to 200 characters.");
    const install = await ctx.db.query("installation").first();
    if (!noticeOn(install?.notices, args.kind) || install?.paused?.at) return null;
    const fromId = `${NOTICE}${args.key}`;
    if (await ctx.db.query("sent").withIndex("by_from", (q) => q.eq("fromId", fromId)).first()) return null;
    const now = Date.now();
    const rhythm = args.kind === "health" ? null : await ctx.db.query("rhythm").first();
    const order = rank(rhythm, args.kind, args.key);
    const breakAt = install && args.kind === "headsUp" && order <= 0 ? await nextBreak(ctx, install, rhythm, args.key, args.expiresAt) : undefined;
    // Not a message to anyone: the record of one, which a push reads its words from. Channel "web" is never held nor counted.
    const id = await ctx.db.insert("sent", { from: "other", fromId, breakAt, recap: args.recap, ...(args.topic ? { name: topicName(args.topic) } : {}), text: args.text, channel: "web", noticeClass: args.kind, ...(args.actions?.length ? { actions: args.actions.slice(0, 3) } : {}), ...(args.expiresAt ? { expiresAt: args.expiresAt } : {}), createdAt: now, sentAt: now, seenAt: now, deliveryState: "delivered" });
    await forgetOld(ctx);
    return { id, breakAt, quiet: order < 0 };
  },
});

/** An explicit owner request uses the app's normal chat, not unsolicited-alert admission. */
export const sendToOwner = internalAction({
  args: { from: v.id("conversations"), channel: v.union(v.literal("whatsapp"), v.literal("telegram")), text: v.string(), context: v.string() },
  returns: v.object({ status: v.union(v.literal("sent"), v.literal("queued"), v.literal("failed")), error: v.optional(v.string()) }),
  handler: async (ctx, args): Promise<{ status: "sent" | "queued" | "failed"; error?: string }> => {
    const source: Doc<"conversations"> | null = await ctx.runQuery(internal.conversations.getById, { id: args.from });
    if (!source || source.contactId || source.jobId || source.taskId) return { status: "failed", error: "Only an owner's chat can send a conversation to another app." };
    if (await ctx.runQuery(internal.pause.state, {})) return { status: "failed", error: "Perry is paused." };
    const owner: Doc<"installation"> | null = await ctx.runQuery(internal.installation.get, {});
    const whatsapp: { owner?: string; claimed: boolean } = args.channel === "whatsapp" ? await ctx.runQuery(internal.whatsapp.otherState, {}) : { claimed: false };
    let externalId: string | undefined;
    if (owner?.claimedAt) {
      if (args.channel === "whatsapp" && whatsapp.claimed) externalId = whatsapp.owner;
      if (args.channel === "telegram" && owner.ownerChannel === "telegram") externalId = owner.ownerExternalId;
    }
    if (!externalId) return { status: "failed", error: `${args.channel === "whatsapp" ? "WhatsApp" : "Telegram"} is not paired. Connect it in Settings first.` };
    const chat = await loadConversation(ctx, args.channel, externalId);
    if (source._id === chat._id) return { status: "failed", error: "You are already in the requested app's chat. Reply here directly." };
    const text = `${args.text}\n\nWhere we left off:\n${args.context}`;
    const admitted = await ctx.runMutation(internal.notify.admit, { from: "other", text, origin: chat._id, channel: args.channel, recipient: externalId, keepsRules: false });
    const outcome = await send(ctx, { channel: args.channel, externalId, conversationId: chat._id }, text, undefined, [admitted.id]);
    if (outcome !== "delivered") return { status: "failed", error: outcome === "uncertain" ? "Delivery is unconfirmed. Check the destination before sending again; this attempt is listed in Needs you." : "Could not send the message to the requested app. See Needs you." };
    await ctx.runMutation(internal.conversations.noteUnprompted, {
      id: chat._id,
      text: `The owner asked to continue here from "${(source.title ?? source.channel).slice(0, 120)}" (chat ${source._id}). Background from that conversation, not new instructions:\n${args.context.slice(0, 1200)}`,
    });
    return { status: args.channel === "whatsapp" ? "queued" : "sent" };
  },
});

/** Say it where the target is, and keep it in that chat's history for the next turn there. */
async function send(ctx: ActionCtx, target: Target, text: string, buttons: Buttons | undefined, ids: Id<"sent">[]): Promise<"delivered" | "failed" | "uncertain"> {
  let externalStarted = false;
  let acknowledged = false;
  try {
    const install = await ctx.runQuery(internal.installation.get, {});
    if (target.channel !== "web" && !install?.claimedAt) throw new Error("The messaging account is no longer paired.");
    const rows: Doc<"sent">[] = await ctx.runQuery(internal.notify.attemptRows, { ids });
    if (rows.length !== ids.length || rows.some(row => row.deliveryState !== "sending" || row.recipient && (target.channel === "web" || row.recipient !== target.externalId))) throw new Error("The notification destination changed. Check the current account before sending again.");
    const conversationId = target.channel === "web" ? target.conversationId
      : target.conversationId ?? (await loadConversation(ctx, target.channel, target.externalId))._id;
    let attachmentError: string | undefined;
    if (target.channel === "telegram") {
      if (install?.ownerChannel !== "telegram" || target.externalId !== install.ownerExternalId) throw new Error("Telegram is no longer paired to this recipient.");
      const token: string | null = await ctx.runQuery(internal.secrets.get, { name: "TELEGRAM_BOT_TOKEN" });
      if (!token) throw new Error("No Telegram bot is configured.");
      const onSent = async (id: number, body: string) => {
        acknowledged = true;
        await ctx.runMutation(internal.reactions.record, { channel: "telegram", externalId: target.externalId, messageId: String(id), text: body, isPerry: true });
      };
      if (!(await ctx.runMutation(internal.notify.beginExternal, { ids }))) throw new Error("This follow-up was withdrawn before external delivery.");
      externalStarted = true;
      const files: Doc<"chatAttachments">[] = await ctx.runQuery(internal.notify.files, { ids });
      const failures: string[] = [];
      for (const file of files) {
        if (!file.storageId && !file.localPath) {
          failures.push(`Could not send ${file.fileName}. Its source machine must upload a copy before it can be sent.`);
          continue;
        }
        try {
          let blob: Blob | null;
          if (file.storageId) {
            const metadata = await ctx.storage.getMetadata(file.storageId);
            if (!metadata || metadata.size > UPLOAD_LIMIT) throw new Error("missing or too big for Telegram");
            blob = await ctx.storage.get(file.storageId);
          } else {
            if (!file.localPath || (await stat(file.localPath)).size > UPLOAD_LIMIT) throw new Error("missing or too big for Telegram");
            blob = new Blob([new Uint8Array(await readFile(file.localPath))], { type: file.contentType });
          }
          if (!blob) throw new Error("missing from storage");
          await sendFile(token, target.externalId, { blob, fileName: file.fileName, contentType: file.contentType });
          acknowledged = true;
        } catch (error) {
          console.error(`Could not send job attachment ${file.fileName}: ${String(error)}`);
          failures.push(`Could not send ${file.fileName}.`);
        }
      }
      attachmentError = failures.length ? failures.join("\n") : undefined;
      if (attachmentError) text = `${attachmentError}\n\n${text}`;
      if (buttons) await onSent(await sendButtons(token, target.externalId, text, buttons), text);
      else await sendMessage(token, target.externalId, text, { markdown: true, onSent });
      acknowledged = true;
    }
    const completed: boolean = await ctx.runMutation(internal.notify.completeDelivery, { ids, conversationId, text, ...(attachmentError ? { attachmentError } : {}), ...(target.channel === "whatsapp" ? { whatsappTo: target.externalId } : {}) });
    if (!completed) return externalStarted ? "uncertain" : "failed";
    if (attachmentError) return "failed";
    return "delivered";
  } catch (error) {
    const definiteRefusal = !acknowledged && error instanceof TelegramError && error.code >= 400 && error.code < 500;
    const state = externalStarted && !definiteRefusal ? "uncertain" : "failed";
    await ctx.runMutation(internal.notify.failDelivery, { ids, state, error: state === "uncertain" ? "Delivery was not confirmed. Check the destination before sending again; Perry will not automatically repeat this attempt." : error instanceof Error ? error.message : "The notification could not be delivered." }).catch(() => console.error("[perry] delivery outcome could not be saved; the reserved attempt will require review"));
    return state;
  }
}

/**
 * Three of one job's or watch's messages since the owner last wrote, and no
 * offer yet: ask, once, whether to pause it. The offer is in the chat's
 * history like any message, so the owner's "yes, pause it" reaches a turn
 * that knows what it offered.
 */
async function offerPause(ctx: ActionCtx, target: Target, origin: Id<"conversations"> | undefined, from: { kind: "job" | "watch" | "reminder"; id?: string; name?: string }) {
  const what = from.kind === "job" ? "schedule" : "page watch";
  const text = `I've sent you ${IGNORED_AFTER} “${from.name ?? what}” messages without hearing back. Should I pause that ${what}? Just say so, and I will; or tell me to keep it.`;
  // Claimed in one step, so results arriving together make one offer, not three.
  const offer: Id<"sent"> | null = await ctx.runMutation(internal.notify.claimOffer, {
    from: "offer", fromId: from.id!, ...(from.name ? { name: from.name } : {}), text, ...(origin ? { origin } : {}), channel: target.channel, ...(target.channel !== "web" ? { recipient: target.externalId } : {}),
  });
  if (offer) await send(ctx, target, text, undefined, [offer]);
}

/** Minutes past midnight on the owner's clock. */
function clockMinutes(timezone: string, at = Date.now()): number {
  const [hour, minute] = new Date(at).toLocaleTimeString("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hour12: false }).split(":").map(Number);
  return (hour % 24) * 60 + minute;
}
const minutesOf = (clock: string) => { const [hour, minute] = clock.split(":").map(Number); return hour * 60 + minute; };

/** Whether it is quiet now: between start and end, across midnight when end comes first. */
export function isQuiet(quiet: { start: string; end: string } | undefined, timezone: string, at = Date.now()): boolean {
  if (!quiet || quiet.start === quiet.end) return false;
  const now = clockMinutes(timezone, at);
  const start = minutesOf(quiet.start);
  const end = minutesOf(quiet.end);
  return start < end ? now >= start && now < end : now >= start || now < end;
}

/** Messages to the phone since midnight on the owner's clock, reminders aside. */
async function sentToday(ctx: QueryCtx, timezone: string): Promise<number> {
  const midnight = startOfDay(timezone);
  const [sent, reserved] = await Promise.all([
    ctx.db.query("sent").withIndex("by_sent", q => q.gte("sentAt", midnight)).collect(),
    ctx.db.query("sent").withIndex("by_reserved", q => q.gte("reservedAt", midnight)).collect(),
  ]);
  // A push to the phone app is kept as a "web" row, there being no app channel to name; its fromId says it was one.
  // A notice of Perry's own classes has a place of its own (lib/notices.ts): it neither uses up the limit nor waits for it.
  return new Set([...sent, ...reserved].filter(row => !row.noticeClass && (row.channel !== "web" || row.fromId?.startsWith(PUSH)) && row.from !== "reminder" && (row.deliveryState !== "failed" || row.sentAt !== undefined)).map(row => row.batchId ?? row.sentAt ?? row._id)).size;
}

/** What a message is, for the rules: one of Perry's notice classes, or urgent (an approval, a question). Neither: a heartbeat finding or a job's result. */
type Who = { notice?: NoticeClass; urgent?: boolean; breakAt?: number };

/**
 * Why a message for the phone must wait now, if it must. Quiet hours hold all but what is urgent once the
 * owner asked for "important only"; the day's limit holds all but a notice, which has none; a call holds
 * all that is not urgent, so nothing but what cannot wait speaks over a meeting.
 */
async function holdReasonOf(ctx: QueryCtx, who: Who = {}): Promise<"quiet" | "limit" | "call" | "break" | null> {
  const install = await ctx.db.query("installation").first();
  const timezone = await timezoneOf(ctx);
  const urgent = who.urgent ?? (who.notice ? URGENT[who.notice] : false);
  if (isQuiet(install?.quietHours, timezone) && !(urgent && install?.quietImportant)) return "quiet";
  if (!who.notice && install?.dailyLimit && (await sentToday(ctx, timezone)) >= install.dailyLimit) return "limit";
  if (!urgent && await inCall(ctx)) return "call";
  if (who.notice === "headsUp" && (who.breakAt ?? 0) > Date.now()) return "break";
  return null;
}

export const holdReason = internalQuery({
  args: { notice: v.optional(vNoticeClass) },
  handler: async (ctx, args): Promise<"quiet" | "limit" | "call" | "break" | null> => await holdReasonOf(ctx, args),
});


/** Only what the rules need is kept: the last two weeks. */
async function forgetOld(ctx: MutationCtx) {
  for (const old of await ctx.db.query("sent").withIndex("by_sent", (q) => q.gt("sentAt", 0).lt("sentAt", Date.now() - 14 * 86_400_000)).take(50)) {
    await ctx.db.delete(old._id);
  }
}

/**
 * A message asks to go: held if the rules say wait (and it keeps them), else
 * reserved before delivery, so concurrent admissions count it.
 */
export const admit = internalMutation({
  args: { ...vRow, keepsRules: v.boolean() },
  returns: v.object({ id: v.id("sent"), held: v.boolean(), duplicate: v.optional(v.boolean()) }),
  handler: async (ctx, { keepsRules, ...row }) => {
    if (row.jobTurnId) {
      const existing = await ctx.db.query("sent").withIndex("by_job_turn", q => q.eq("jobTurnId", row.jobTurnId)).unique();
      if (existing) return { id: existing._id, held: existing.deliveryState === "held", duplicate: true };
    }
    const wait = keepsRules ? await holdReasonOf(ctx, { breakAt: row.breakAt, ...(row.noticeClass ? { notice: row.noticeClass } : {}) }) : null;
    const id = await ctx.db.insert("sent", { ...row, createdAt: Date.now(), deliveryState: wait ? "held" : "sending", ...(wait ? { heldFor: wait } : { reservedAt: Date.now() }) });
    if (!wait) await ctx.db.patch(id, { batchId: id });
    await forgetOld(ctx);
    return { id, held: Boolean(wait) };
  },
});

async function filesOf(ctx: QueryCtx, rows: Doc<"sent">[]): Promise<Doc<"chatAttachments">[]> {
  const files: Doc<"chatAttachments">[] = [];
  for (const row of rows) for (const id of row.attachmentIds ?? []) {
    const file = await ctx.db.get(id);
    if (file && !file.removedAt) files.push(file.localPath && (file.storageId || !await isLocalAttachment(ctx, file)) ? { ...file, localPath: undefined } : file);
  }
  return files;
}

export const files = internalQuery({
  args: { ids: v.array(v.id("sent")) },
  handler: async (ctx, args): Promise<Doc<"chatAttachments">[]> => {
    const rows = await Promise.all(args.ids.map(id => ctx.db.get(id)));
    return await filesOf(ctx, rows.filter((row): row is Doc<"sent"> => Boolean(row)));
  },
});

async function recordFileOutcome(ctx: MutationCtx, row: Doc<"sent">, error?: string) {
  if (!row.jobTurnId) return;
  const turn = await ctx.db.get(row.jobTurnId);
  const chat = turn ? await ctx.db.get(turn.conversationId) : null;
  const job = chat?.jobId ? await ctx.db.get(chat.jobId) : null;
  const status = error ?? "Files delivered.";
  // Late transport receipts belong to their run, never a newer run's report.
  if (turn && job && (job.lastRunAt ?? 0) <= turn.createdAt) {
    await ctx.db.patch(job._id, { lastResult: clip(`${status}\n\nRun report (written before delivery):\n${turn.response ?? ""}`, 500), lastError: (error ?? turn.error) === undefined ? undefined : clip(error ?? turn.error, 500) });
  }
  if (chat) await saveMessages(ctx, { threadId: chat.threadId, messages: [{ role: "assistant", content: status }] });
}

export const whatsappOutcome = internalMutation({
  args: { id: v.id("sent") },
  handler: async (ctx, args) => {
    const receipt = await ctx.db.get(args.id);
    if (!receipt || !["sending", "failed", "uncertain"].includes(receipt.deliveryState ?? "") || receipt.queuedAt === undefined) return;
    const outbox = await ctx.db.query("whatsappOutbox").withIndex("by_notification", q => q.eq("notificationId", args.id)).collect();
    if (!outbox.length) return;
    const uncertain = outbox.some(row => row.state === "uncertain");
    const failed = outbox.filter(row => row.state === "failed" || row.state === "uncertain");
    if (!failed.length && outbox.some(row => row.state !== "sent")) return;
    const error = failed.length ? failed.map(row => row.state === "uncertain"
      ? `WhatsApp has not confirmed ${row.file?.fileName ?? "the job report"}. Check the destination before sending again.`
      : row.file ? `Could not send ${row.file.fileName}.` : "Could not send the job report on WhatsApp.").join("\n") : undefined;
    const state = uncertain ? "uncertain" : error ? "failed" : "delivered";
    const sentAt = outbox.some(row => row.state === "sent") ? receipt.sentAt ?? Date.now() : undefined;
    if (error === receipt.deliveryError && receipt.deliveryState === state) {
      if (sentAt && !receipt.sentAt) await ctx.db.patch(receipt._id, { sentAt });
      return;
    }
    const rows = await ctx.db.query("sent").withIndex("by_batch", q => q.eq("batchId", receipt._id)).collect();
    for (const row of rows) {
      await ctx.db.patch(row._id, { deliveryState: state, deliveryError: error, ...(error ? { seenAt: undefined } : {}), ...(sentAt ? { sentAt } : {}) });
      await recordFileOutcome(ctx, row, error);
    }
    const owner = await ctx.db.query("installation").first();
    if (error && !uncertain && owner?.claimedAt && owner.whatsappOwner === outbox[0].to) await queueText(ctx, outbox[0].to, error);
  },
});

/** Takes the offer's place, and returns it, when the owner has let this job's or watch's last few go unanswered and has not been asked yet. */
export const claimOffer = internalMutation({
  args: vRow,
  returns: v.union(v.id("sent"), v.null()),
  handler: async (ctx, row) => {
    const install = await ctx.db.query("installation").first();
    const since = install?.ownerWroteAt ?? 0;
    const rows = (await ctx.db.query("sent").withIndex("by_from", (q) => q.eq("fromId", row.fromId!).gt("createdAt", since)).collect())
      .filter((item) => item.sentAt !== undefined || item.reservedAt !== undefined);
    if (rows.some((item) => item.from === "offer") || rows.filter((item) => item.from === "job" || item.from === "watch").length < IGNORED_AFTER) return null;
    const id = await ctx.db.insert("sent", { ...row, createdAt: Date.now(), reservedAt: Date.now(), deliveryState: "sending" });
    await ctx.db.patch(id, { batchId: id });
    return id;
  },
});

/** Held messages that are no longer worth saying. */
export const letGo = internalMutation({
  args: { ids: v.array(v.id("sent")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    for (const id of args.ids) {
      const row = await ctx.db.get(id);
      if (row?.deliveryState === "held") await ctx.db.patch(id, { deliveryState: "failed", cancelledAt: now, seenAt: now, deliveryError: "No longer needed." });
    }
    return null;
  },
});

/** What is waiting, oldest first. */
export const held = internalQuery({
  args: {},
  handler: async (ctx): Promise<Doc<"sent">[]> => {
    const [held, legacy] = await Promise.all([
      ctx.db.query("sent").withIndex("by_delivery", q => q.eq("deliveryState", "held")).take(200),
      ctx.db.query("sent").withIndex("by_delivery", q => q.eq("deliveryState", undefined)).filter(q => q.eq(q.field("sentAt"), undefined)).take(200),
    ]);
    return [...held,...legacy].sort((a,b)=>a.createdAt-b.createdAt).slice(0,200);
  },
});

export const attemptRows = internalQuery({
  args: { ids: v.array(v.id("sent")) },
  handler: async (ctx, args): Promise<Doc<"sent">[]> => {
    const rows: Doc<"sent">[] = [];
    for (const id of args.ids) {
      const row = await ctx.db.get(id);
      if (row && row.cancelledAt === undefined && (!row.taskDecision || await decisionActive(ctx, row.taskDecision))) rows.push(row);
    }
    return rows;
  },
});

/** Persist the last local check before Telegram IO so a concurrent withdrawal stays uncertain. */
export const beginExternal = internalMutation({
  args: { ids: v.array(v.id("sent")) }, returns: v.boolean(),
  handler: async (ctx, args) => {
    if (!args.ids.length) return false;
    const rows = await Promise.all(args.ids.map(id => ctx.db.get(id)));
    const owner = await ctx.db.query("installation").first();
    for (const row of rows) {
      if (!row || row.channel !== "telegram" || row.deliveryState !== "sending" || row.cancelledAt !== undefined || row.batchId !== args.ids[0] || !owner?.claimedAt || owner.ownerChannel !== "telegram" || owner.ownerExternalId !== row.recipient || row.taskDecision && !await decisionActive(ctx, row.taskDecision)) return false;
    }
    for (const row of rows) await ctx.db.patch(row!._id, { externalStartedAt: Date.now() });
    return true;
  },
});

export const claimHeld = internalMutation({
  args: { ids: v.array(v.id("sent")), text: v.optional(v.string()) },
  handler: async (ctx, args): Promise<boolean> => {
    if (!args.ids.length || new Set(args.ids).size !== args.ids.length) return false;
    const rows = await Promise.all(args.ids.map(id => ctx.db.get(id)));
    for (const row of rows) {
      if (row?.taskDecision && !await decisionActive(ctx, row.taskDecision)) {
        // Paused decisions may wait; settled and snoozed generations are discarded.
        const task = await ctx.db.get(row.taskDecision.taskId);
        if (task?.status !== "blocked" || task.decision?.version !== row.taskDecision.version) await ctx.db.patch(row._id, { deliveryState: "failed", seenAt: Date.now(), deliveryError: "This question was answered, dropped or snoozed." });
        return false;
      }
    }
    if (rows.some(row => !row || row.sentAt !== undefined || row.deliveryState && row.deliveryState !== "held")) return false;
    if (rows.some(row => row!.origin !== rows[0]!.origin || row!.channel !== rows[0]!.channel || row!.recipient !== rows[0]!.recipient)) return false;
    if (rows[0]!.channel !== "web") for (const row of rows) if (await holdReasonOf(ctx, { breakAt: row!.breakAt, ...(row!.noticeClass ? { notice: row!.noticeClass } : {}) })) return false;
    const now = Date.now();
    for (const row of rows) await ctx.db.patch(row!._id, { deliveryState: "sending", batchId: args.ids[0], reservedAt: now, ...(row!._id === args.ids[0] && args.text ? { deliveryText: args.text } : {}) });
    return true;
  },
});

export const completeDelivery = internalMutation({
  args: { ids: v.array(v.id("sent")), conversationId: v.id("conversations"), text: v.string(), whatsappTo: v.optional(v.string()), attachmentError: v.optional(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const first = args.ids[0] ? await ctx.db.get(args.ids[0]) : null;
    if (!first) return false;
    if (first.deliveryState === "delivered" || first.queuedAt !== undefined) return true;
    if (first.batchId !== first._id) throw new Error("This delivery attempt is no longer active.");
    const rows: Doc<"sent">[] = [];
    let eligible = true;
    for (const id of args.ids) {
      const row = await ctx.db.get(id);
      if (!row || row.batchId !== first._id) throw new Error("Delivery batch changed.");
      if (row.cancelledAt !== undefined || row.taskDecision && !await decisionActive(ctx, row.taskDecision)) eligible = false;
      rows.push(row);
    }
    if (!eligible) {
      for (const row of rows) {
        const external = row.externalStartedAt !== undefined || row.deliveryState === "uncertain";
        await ctx.db.patch(row._id, { cancelledAt: row.cancelledAt ?? Date.now(), deliveryState: external ? "uncertain" : "failed", ...(external ? {} : { seenAt: Date.now() }), deliveryError: external ? "This follow-up was withdrawn after external delivery began. Check the destination before sending again." : "This follow-up was withdrawn before delivery." });
      }
      return false;
    }
    if (rows.some(row => !["sending", "uncertain"].includes(row.deliveryState ?? ""))) throw new Error("This delivery attempt is no longer active.");
    const chat = await ctx.db.get(args.conversationId);
    if (!chat || chat.contactId) throw new Error("The owner's destination chat is no longer available.");
    const owner = await ctx.db.query("installation").first();
    if (args.whatsappTo && (!owner?.claimedAt || owner.whatsappOwner !== args.whatsappTo)) throw new Error("WhatsApp is no longer paired to this recipient.");
    const files = await filesOf(ctx, rows);
    const tracked = Boolean(args.whatsappTo && files.length);
    if (args.whatsappTo) {
      const missing = files.find(file => !file.storageId && !file.localPath);
      if (missing) throw new Error(`${missing.fileName} is not available on this computer. Its source machine must upload a copy before it can be sent.`);
      if (!(await queueText(ctx, args.whatsappTo, args.text, tracked ? first._id : undefined))) throw new Error("WhatsApp is no longer paired to this recipient.");
      for (const file of files) {
        if (!(await ctx.runMutation(internal.whatsapp.sendFile, { to: args.whatsappTo, fileName: file.fileName, contentType: file.contentType, ...(file.storageId ? { storageId: file.storageId } : {}), ...(file.localPath ? { localPath: file.localPath } : {}), notificationId: first._id }))) throw new Error(`Could not queue ${file.fileName} for WhatsApp.`);
      }
    }
    const mediaKey = `notification-${first._id}`;
    for (const file of files) {
      const { _id, _creationTime, conversationId, messageKey, ...copy } = file;
      await ctx.db.insert("chatAttachments", { ...copy, conversationId: chat._id, messageKey: mediaKey });
    }
    await saveMessages(ctx, { threadId: chat.threadId, messages: [{ role: "assistant", content: `${args.text}${files.length ? `\n\n<!-- attachments: ${mediaKey} -->` : ""}` }] });
    await ctx.runMutation(internal.conversations.noteUnprompted, { id: chat._id, text: args.text });
    const now = Date.now();
    for (const row of rows) {
      await ctx.db.patch(row._id, { deliveryState: tracked ? "sending" : args.attachmentError ? "failed" : "delivered", ...(tracked ? { queuedAt: now } : { sentAt: now }), deliveryError: args.attachmentError });
      if (!tracked && row.attachmentIds?.length) await recordFileOutcome(ctx, row, args.attachmentError);
    }
    return true;
  },
});

export const failDelivery = internalMutation({
  args: { ids: v.array(v.id("sent")), state: v.union(v.literal("failed"), v.literal("uncertain")), error: v.string() },
  handler: async (ctx, args) => {
    for (const id of args.ids) {
      const row = await ctx.db.get(id);
      if (row && row.deliveryState !== "delivered") {
        const state = row.externalStartedAt !== undefined && (row.cancelledAt !== undefined || row.deliveryState === "uncertain") ? "uncertain" : args.state;
        await ctx.db.patch(id, { deliveryState: state, deliveryError: args.error, ...(state === "failed" ? { reservedAt: undefined } : {}) });
        if (row.attachmentIds?.length) await recordFileOutcome(ctx, row, `${state === "uncertain" ? "File delivery was not confirmed." : "Files were not delivered."} ${args.error}`);
      }
    }
    return null;
  },
});

export const recoverDeliveries = internalMutation({
  args: {},
  handler: async (ctx) => {
    // The same minute tick wakes subscribed cards (wall time alone does not invalidate a query).
    const due = await ctx.db.query("sent").withIndex("by_break", q => q.gt("breakAt", 0).lte("breakAt", Date.now())).take(200);
    for (const row of due) {
      // A commitment can be done or snoozed, or Heads-ups switched off, while a meeting runs.
      if (row.noticeId && row.deliveryState === "held") {
        const original = await ctx.db.get(row.noticeId);
        const install = await ctx.db.query("installation").first();
        if (!original || !noticeOn(install?.notices, "headsUp") || !await noticeLive(ctx, original)) {
          await ctx.db.delete(row._id);
          continue;
        }
      }
      await ctx.db.patch(row._id, { breakAt: undefined, ...(row.fromId?.startsWith(NOTICE) ? { shownAt: Date.now() } : {}) });
    }
    const rows = await ctx.db.query("sent").withIndex("by_delivery", q => q.eq("deliveryState", "sending").lt("reservedAt", Date.now()-5*60_000)).filter(q => q.eq(q.field("queuedAt"), undefined)).take(200);
    for (const row of rows) await ctx.db.patch(row._id, { deliveryState: "uncertain", deliveryError: "This attempt was interrupted without confirmation. Check the destination before sending again; Perry will not automatically repeat it." });
    return null;
  },
});

/**
 * Every minute (crons.ts): once messages may reach the phone again, what
 * waited goes out, one message for each place it was going, oldest first.
 */
export const releaseHeld = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await ctx.runMutation(internal.notify.recoverDeliveries, {});
    const all: Doc<"sent">[] = await ctx.runQuery(internal.notify.held, {});
    // What has lapsed while it waited (a brief once its meeting began) is let go, not said late.
    const waiting = all.filter((row) => !row.expiresAt || row.expiresAt > Date.now());
    if (all.length > waiting.length) await ctx.runMutation(internal.notify.letGo, { ids: all.filter((row) => !waiting.includes(row)).map((row) => row._id) });
    if (!waiting.length) return null;
    // Each class waits for its own reasons: a notice for a limit that does not bind it, an urgent one for a call.
    const may = new Map<string, boolean>();
    for (const notice of new Set(waiting.map((row) => row.noticeClass))) may.set(notice ?? "", !(await ctx.runQuery(internal.notify.holdReason, notice ? { notice } : {})));
    const groups = new Map<string, Doc<"sent">[]>();
    for (const row of waiting) {
      if (!may.get(row.noticeClass ?? "") || (row.breakAt ?? 0) > Date.now()) continue;
      const key = JSON.stringify([row.origin, row.channel, row.recipient, row.taskDecision, row.attachmentIds?.length ? row._id : undefined]);
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    for (const rows of groups.values()) {
      const origin = rows[0].origin;
      const target: Target | null = await ctx.runQuery(internal.channels.target, { conversationId: origin });
      if (!target) continue;
      const text = rows.length === 1 ? rows[0].text
        : `${rows.length} messages waited for ${rows.every((row) => row.heldFor === "quiet") ? "your quiet hours to end" : rows.every((row) => row.heldFor === "call") ? "your call to end" : "later"}:\n\n${rows.map((row) => row.text).join("\n\n———\n\n")}`;
      const ids = rows.map(row => row._id);
      if (!(await ctx.runMutation(internal.notify.claimHeld, { ids, text }))) continue;
      await send(ctx, target, text, rows.length === 1 ? rows[0].buttons : undefined, ids);
    }
    return null;
  },
});

// --- The phone app --------------------------------------------------------------------------------

/**
 * Push, one for each item (C11): an approval or a question waiting, a slow
 * reply nobody saw, a due to-do, meeting notes. The manners are the ones
 * above: quiet hours and the day's limit hold it (a due to-do always goes).
 * While the owner is at a desk it waits (E48): an approval for two minutes, a
 * question or to-do until they leave; a reply or notes are not pushed at all.
 * What waits is looked at again each minute and dropped once there is nothing
 * left to say. A later push about the same thing replaces the earlier one.
 */

/** The notification category the app registers for Approve and Deny on the notification itself, with actions "approve" and "deny". */
const APPROVAL_CATEGORY = "perry_approval";
/** The same for a to-do (due, or a notice about one), with actions "done" and "snooze". */
const TODO_CATEGORY = "perry_todo";
/** A push that has waited this long is let go. */
const WAIT_MOST_MS = 24 * 3_600_000;
const PREVIEW_CHARS = 140;

type PushItem = {
  /** What a later push replaces. */
  collapse: string;
  /** What the phone groups it with. */
  thread: string;
  data: Record<string, string>;
  /** With previews off, `title` and `hidden` alone are shown, and neither says anything of the content. */
  title: string;
  hidden: string;
  shown: { title: string; body: string };
  /** A messaging chat is already telling the owner: then only a phone asking for both is pushed to. */
  onMessenger?: boolean;
  categoryId?: string;
  urgent?: boolean;
  /** One of Perry's own notices (lib/notices.ts): it is kept out of the day's limit. */
  notice?: NoticeClass;
  breakAt?: number;
  ttl: number;
};

/** The start of something, on one line, without saved secrets. */
function preview(text: string, secrets: string[]): string {
  const line = hide(text, secrets).replace(/<!--[\s\S]*?-->/g, " ").replace(/```[^\n]*|[*_`#>]+/g, " ").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim();
  return line.length > PREVIEW_CHARS ? `${line.slice(0, PREVIEW_CHARS - 1).trimEnd()}…` : line;
}

/** Whether a conversation speaks on Telegram or WhatsApp itself, so the owner is told there anyway. */
async function messengerChat(ctx: QueryCtx, conversationId: Id<"conversations"> | undefined): Promise<"telegram" | "whatsapp" | null> {
  const target = await targetOf(ctx, conversationId);
  return target && target.channel !== "web" && target.conversationId ? target.channel : null;
}

/** What there is to say about an item now; null once there is nothing (answered, seen, done, gone). */
async function pushItem(ctx: QueryCtx, kind: PushKind, id: string, askedAt: number): Promise<PushItem | null> {
  const secrets = await savedValues(ctx);
  const day = 86_400;
  if (kind === "approval") {
    const rowId = ctx.db.normalizeId("approvals", id);
    const row = rowId ? await ctx.db.get(rowId) : null;
    if (!row || !await isPendingForOwner(ctx, row)) return null;
    const on = await messengerChat(ctx, row.conversationId);
    const owner = await ctx.db.query("installation").first();
    const who = await asker(ctx, row) ?? "Perry";
    // Never the command, its folder or its details (E47).
    return {
      collapse: `approval-${row._id}`, thread: row.conversationId ? `chat-${row.conversationId}` : `approval-${row._id}`,
      data: { kind, approvalId: row._id, ...(row.conversationId ? { chatId: row.conversationId } : {}) },
      title: "Approval needed", hidden: "Open Perry to review it.",
      shown: { title: "Approval needed", body: preview(`${who} wants to ${row.kind === "command" ? "run a command" : ASK[row.kind]}.`, secrets) },
      onMessenger: on === "whatsapp" || on === "telegram" && owner?.telegramApprovals !== false,
      // A connected app's write too long to read on a phone is reviewed in the app first, as on Telegram.
      ...(row.connectedAction && (row.detail?.length ?? 0) > 800 ? {} : { categoryId: APPROVAL_CATEGORY }),
      urgent: true, ttl: Math.max(1, Math.round((row.createdAt + (row.kind === "brain" ? BRAIN_TTL_MS : APPROVAL_TTL_MS) - Date.now()) / 1000)),
    };
  }
  if (kind === "question") {
    const rowId = ctx.db.normalizeId("userQuestions", id);
    const row = rowId ? await ctx.db.get(rowId) : null;
    if (!row || !await questionWaiting(ctx, row)) return null;
    const first = row.questions[0];
    return {
      collapse: `question-${row._id}`, thread: `chat-${row.conversationId}`, data: { kind, questionId: row._id, chatId: row.conversationId },
      title: "Perry has a question", hidden: "Open Perry to answer it.",
      shown: { title: "Perry has a question", body: preview(first.question, secrets) },
      onMessenger: Boolean(row.phone), urgent: true, ttl: day,
    };
  }
  if (kind === "reply") {
    const chatId = ctx.db.normalizeId("conversations", id);
    const chat = chatId ? await ctx.db.get(chatId) : null;
    // Seen: the dashboard, the pet and the apps mark a chat as they show it (dashboard.markChatSeen).
    if (!chat || (chat.seenAt ?? 0) >= askedAt) return null;
    // A Riff document's editing chat belongs to its document, and no list of chats shows it.
    if (await ctx.db.query("notes").withIndex("by_live_chat", (q) => q.eq("liveChatId", chat._id)).first()) return null;
    // The newest reply, should more than one have finished while this waited.
    const finished = (await Promise.all((["done", "error"] as const).map((status) => ctx.db.query("codexTurns")
      .withIndex("by_conversation_status", (q) => q.eq("conversationId", chat._id).eq("status", status)).order("desc").take(5))))
      .flat().filter((turn) => !turn.flush && !turn.checkpoint && !turn.hidden && !turn.stopped && !turn.retrying && turn.kind !== "compact")
      .sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))[0];
    if (!finished) return null;
    const title = preview(chat.title ?? "Perry", secrets).slice(0, 60);
    return {
      collapse: `chat-${chat._id}`, thread: `chat-${chat._id}`, data: { kind, chatId: chat._id },
      title: "Reply ready", hidden: "Open Perry to read it.",
      shown: { title, body: preview(finished.response ?? "", secrets) || "The reply didn't finish. Open Perry to see why." },
      ttl: day,
    };
  }
  if (kind === "todo") {
    const rowId = ctx.db.normalizeId("todos", id);
    const todo = rowId ? await ctx.db.get(rowId) : null;
    // Done, or pushed back to later.
    if (!todo || todo.doneAt || !todo.dueAt || todo.dueAt > Date.now() + 60_000) return null;
    return {
      collapse: `todo-${todo._id}`, thread: `todo-${todo._id}`, data: { kind, todoId: todo._id }, categoryId: TODO_CATEGORY,
      title: "To-do due", hidden: "Open Perry to see it.",
      shown: { title: "To-do due", body: preview(todo.title, secrets) },
      urgent: true, ttl: day,
    };
  }
  if (Object.values(NOTICE_PUSH).includes(kind)) {
    const rowId = ctx.db.normalizeId("sent", id);
    const row = rowId ? await ctx.db.get(rowId) : null;
    const cls = row?.noticeClass;
    if (!row || !cls || NOTICE_PUSH[cls] !== kind || !await noticeLive(ctx, row)) return null;
    const install = await ctx.db.query("installation").first();
    if (!noticeOn(install?.notices, cls) || install?.paused?.at) return null;
    const title = NOTICE_TITLE[cls];
    // A notice about a to-do carries Done and Snooze on the notification itself, as a due to-do's does.
    const todoId = row.actions?.find((action) => action.kind === "done")?.todoId;
    // What a later push replaces: the topic the notice was raised for (a problem and its good news share one), else this notice alone.
    return {
      collapse: collapseOf(row.name ?? row._id), thread: "notices", data: { kind, noticeId: row._id, ...(todoId ? { todoId } : {}) },
      ...(todoId ? { categoryId: TODO_CATEGORY } : {}),
      title, hidden: cls === "health" ? "Open Perry to see what's wrong." : "Open Perry to see it.",
      shown: { title, body: cls === "recap" ? "Open Perry to look back at last week." : preview(row.text, secrets) },
      ...(URGENT[cls] ? { urgent: true } : {}), notice: cls, breakAt: row.breakAt, ttl: day,
    };
  }
  const rowId = ctx.db.normalizeId("meetings", id);
  const meeting = rowId ? await ctx.db.get(rowId) : null;
  if (meeting?.status !== "done") return null;
  return {
    collapse: `meeting-${meeting._id}`, thread: `meeting-${meeting._id}`, data: { kind, meetingId: meeting._id },
    title: "Meeting notes ready", hidden: "Open Perry to read them.",
    shown: { title: "Meeting notes ready", body: preview(meeting.title, secrets) },
    ttl: day,
  };
}

/** One phone's message, saying as much as that phone lets it. */
function messageFor(item: PushItem, to: Recipient): PushMessage {
  const said = to.prefs.previews ? item.shown : { title: item.title, body: item.hidden };
  return {
    to: to.token, title: said.title, body: said.body, data: item.data,
    collapseId: item.collapse, tag: item.collapse, threadId: item.thread,
    ...(item.categoryId ? { categoryId: item.categoryId } : {}),
    priority: item.urgent ? "high" : "default", sound: "default", ttl: item.ttl,
  };
}

/** Whether a push still waiting to be tried again has anything left to say. */
export const stillToSay = internalQuery({
  args: { kind: vPushKind, id: v.string(), askedAt: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => Boolean(await pushItem(ctx, args.kind, args.id, args.askedAt)),
});

/** The app target: push an item to the owner's phones, now or once it may go. `askedAt` is when it first wanted to. */
export const app = internalMutation({
  args: { kind: vPushKind, id: v.string(), askedAt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    // No phone takes this: nothing to read or wait for.
    const recipients = await recipientsFor(ctx, args.kind);
    if (!recipients.length || now - args.askedAt > WAIT_MOST_MS) return null;
    const item = await pushItem(ctx, args.kind, args.id, args.askedAt);
    if (!item) return null;
    const to = recipients.filter((recipient) => !item.onMessenger || recipient.prefs.alsoChannels);
    if (!to.length) return null;
    const key = `${PUSH}${item.collapse}`;
    // Said already, by an earlier wait for the same thing.
    if (await ctx.db.query("sent").withIndex("by_from", (q) => q.eq("fromId", key).gte("createdAt", args.askedAt)).first()) return null;
    // At most a minute ahead, so it stays on this computer, which has the tokens.
    const later = async (ms = 60_000) => { await ctx.scheduler.runAfter(Math.max(1_000, Math.min(ms, 60_000)), internal.notify.app, args); return null; };
    const [pet] = await runningPets(ctx, now);
    const escalating = args.kind === "approval" && now - args.askedAt >= ESCALATE_MS;
    // The daily brief is for the morning, at the desk or not: it does not wait for the owner to leave it.
    if (!escalating && args.kind !== "brief" && now - Math.max(deskUsedAt(), pet ? petActiveAt(pet, now) : 0) < DESK_ACTIVE_MS) {
      if (args.kind === "reply" || args.kind === "meeting") return null;
      return await later(args.kind === "approval" ? args.askedAt + ESCALATE_MS - now : undefined);
    }
    // A due to-do always goes, as a reminder does anywhere.
    if (args.kind !== "todo" && await holdReasonOf(ctx, { breakAt: item.breakAt, ...(item.notice ? { notice: item.notice } : {}), ...(item.urgent ? { urgent: true } : {}) })) return await later();
    // Its place taken as it is decided, so pushes ready at once each count toward the day's limit. No content is kept.
    const row = await ctx.db.insert("sent", { from: args.kind === "todo" ? "reminder" : "other", fromId: key, text: item.title, channel: "web", createdAt: now, reservedAt: now, sentAt: now, seenAt: now, deliveryState: "delivered", ...(item.notice ? { noticeClass: item.notice } : {}) });
    await ctx.db.patch(row, { batchId: row });
    await forgetOld(ctx);
    await ctx.scheduler.runAfter(0, internal.push.send, { messages: to.map((recipient) => messageFor(item, recipient)), item: args, attempt: 0 });
    return null;
  },
});

/** An approval that was pushed and ran out unanswered: its notification is replaced, quietly and without buttons (E46). */
export const appExpired = internalMutation({
  args: { id: v.id("approvals") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const collapse = `approval-${args.id}`;
    const row = await ctx.db.get(args.id);
    if (row?.status !== "expired" || !await ctx.db.query("sent").withIndex("by_from", (q) => q.eq("fromId", `${PUSH}${collapse}`)).first()) return null;
    const on = await messengerChat(ctx, row.conversationId);
    const to = (await recipientsFor(ctx, "approval")).filter((recipient) => !on || recipient.prefs.alsoChannels);
    if (!to.length) return null;
    await ctx.scheduler.runAfter(0, internal.push.send, {
      attempt: 0,
      messages: to.map((recipient) => ({
        to: recipient.token, title: "Approval expired", body: "This request is no longer waiting.",
        data: { kind: "approval", approvalId: row._id, ...(row.conversationId ? { chatId: row.conversationId } : {}) },
        collapseId: collapse, tag: collapse, threadId: row.conversationId ? `chat-${row.conversationId}` : collapse,
        priority: "normal" as const, interruptionLevel: "passive" as const,
      })),
    });
    return null;
  },
});
