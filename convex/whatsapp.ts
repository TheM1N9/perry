import { v } from "convex/values";
import { createHash, randomBytes } from "node:crypto";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { assertDashboardKey } from "./lib/auth";
import { chunkWhatsApp, toWhatsApp, WHATSAPP_MESSAGE_LIMIT } from "./lib/whatsappFormat";
import { callsBy, fullAccessSend, whatsappHandle } from "./contacts";
import { readPersona } from "./persona";
import type { GuestTarget } from "./reactions";
import { vFileDelivery, vGuestMessage } from "./schema";
import { hide, savedValues } from "./vault";
import { phonePrompt } from "./questions";

/**
 * WhatsApp, as a linked device (Baileys, the WhatsApp Web protocol), the way
 * OpenClaw does it. Two ways to set it up, chosen on the dashboard:
 *
 *   self       Perry links to the owner's own WhatsApp, and they talk to it in
 *              their "Message yourself" chat. Linking proves it is them.
 *   separate   Perry links to a number of its own (a spare SIM or eSIM), and
 *              the owner messages it like a contact, claiming it with the
 *              pairing code, as on Telegram.
 *
 * It answers the owner only and never writes to anyone else: WhatsApp does
 * not allow automating an account, and a number that only talks to its owner
 * is the least likely to be banned for it. The connection lives in the server
 * process (server/whatsapp.ts); this is its state, its outbox, and what comes
 * in from it.
 */

const vMode = v.union(v.literal("self"), v.literal("separate"));
const vStatus = v.union(v.literal("starting"), v.literal("qr"), v.literal("code"), v.literal("connected"), v.literal("disconnected"), v.literal("logged-out"), v.literal("expired"), v.literal("off"));

async function linkRow(ctx: QueryCtx): Promise<Doc<"whatsappLink"> | null> {
  return await ctx.db.query("whatsappLink").first();
}
async function install(ctx: QueryCtx) {
  return await ctx.db.query("installation").first();
}

async function revokeOwnerOutgoing(ctx: MutationCtx, to: string | undefined) {
  if (!to) return;
  const pending = await ctx.db.query("whatsappOutbox").withIndex("by_state", q => q.eq("state", "pending"))
    .filter(q => q.eq(q.field("to"), to)).collect();
  for (const row of pending) await ctx.db.patch(row._id, { state: "failed", error: "WhatsApp ownership changed before delivery." });
  for (const id of new Set(pending.flatMap(row => row.notificationId ? [row.notificationId] : []))) {
    await ctx.runMutation(internal.notify.whatsappOutcome, { id });
  }
}

/** A JID without its device part, so the owner's phone and linked devices are one chat. */
export const bareJid = (jid: string) => jid.replace(/:\d+(?=@)/, "");

// --- Dashboard -------------------------------------------------------------

export type WhatsAppView = {
  mode?: "self" | "separate";
  wanted: boolean;
  status: Doc<"whatsappLink">["status"] | "never";
  qr?: string;
  code?: string;
  /** The linked number, as +digits. */
  number?: string;
  error?: string;
  /** When the connection last changed: a new QR or code, for "updated just now". */
  updatedAt?: number;
  /** The owner has claimed it (separate) or linked their own (self). */
  paired: boolean;
  /** For a separate number not yet claimed: the code to send it from the owner's phone. */
  pairingCode?: string;
  homeChannel: "telegram" | "whatsapp";
  telegramPaired: boolean;
};

const numberOf = (jid?: string) => jid ? `+${bareJid(jid).split("@")[0]}` : undefined;

export const status = query({
  args: { key: v.string() },
  handler: async (ctx, args): Promise<WhatsAppView> => {
    assertDashboardKey(args.key);
    const link = await linkRow(ctx);
    const owner = await install(ctx);
    const telegramPaired = Boolean(owner?.claimedAt && owner.ownerChannel === "telegram");
    const paired = Boolean(owner?.whatsappOwner);
    const pairingLive = owner?.pairingCode && (owner.pairingExpiresAt ?? 0) > Date.now();
    return {
      mode: link?.mode,
      wanted: link?.wanted ?? false,
      status: link?.status ?? "never",
      qr: link?.qr,
      code: link?.code,
      number: numberOf(link?.me),
      error: link?.error,
      updatedAt: link?.updatedAt,
      paired,
      pairingCode: link?.mode === "separate" && link.status === "connected" && !paired && pairingLive ? owner!.pairingCode : undefined,
      homeChannel: owner?.homeChannel ?? (telegramPaired || !paired ? "telegram" : "whatsapp"),
      telegramPaired,
    };
  },
});

/** Start linking: the server shows a QR (or, given the phone's number, a code to type on it). */
export const startLinking = mutation({
  args: { key: v.string(), mode: vMode, phone: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const phone = args.phone?.replace(/\D/g, "") || undefined;
    if (args.phone !== undefined && (!phone || phone.length < 8)) throw new Error("Enter the phone's number with its country code, like +91 98765 43210.");
    const link = await linkRow(ctx);
    // A new link starts clean: the number shown is the one this link turns out to be.
    // Synced, no computer holds a new link until one connects it (server/index.ts, WhatsApp's holder).
    const next = { mode: args.mode, wanted: true, phone, status: "starting" as const, qr: undefined, code: undefined, me: undefined, session: undefined, error: undefined, device: undefined, updatedAt: Date.now() };
    if (link) await ctx.db.patch(link._id, next);
    else await ctx.db.insert("whatsappLink", next);
    // A separate number is claimed with a code sent from the owner's phone, as on Telegram.
    if (args.mode === "separate") await ctx.runMutation(internal.installation.startPairing, {});
    return null;
  },
});

/** Unlink: the server logs the device out and forgets it; the owner stops being known on WhatsApp. */
export const unlink = mutation({
  args: { key: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const link = await linkRow(ctx);
    if (link) await ctx.db.patch(link._id, { wanted: false, status: "off", qr: undefined, code: undefined, me: undefined, session: undefined, error: undefined, updatedAt: Date.now() });
    const owner = await install(ctx);
    if (owner) await ctx.db.patch(owner._id, { whatsappOwner: undefined, ...(owner.homeChannel === "whatsapp" ? { homeChannel: undefined } : {}) });
    await revokeOwnerOutgoing(ctx, owner?.whatsappOwner);
    return null;
  },
});

/** A fresh code for claiming a separate number, when the last one ran out. */
export const newPairingCode = mutation({
  args: { key: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    await ctx.runMutation(internal.installation.startPairing, {});
    return null;
  },
});

/** Which app Perry's own messages (the heartbeat, alerts) go to when both are paired. */
export const setHomeChannel = mutation({
  args: { key: v.string(), channel: v.union(v.literal("telegram"), v.literal("whatsapp")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const owner = await install(ctx);
    if (owner) await ctx.db.patch(owner._id, { homeChannel: args.channel });
    return null;
  },
});

// --- The server's connection -----------------------------------------------

export const link = internalQuery({
  args: {},
  handler: async (ctx): Promise<Doc<"whatsappLink"> | null> => await linkRow(ctx),
});

/** What the connection is doing, from server/whatsapp.ts. Linking your own number is the proof it is you. */
export const report = internalMutation({
  args: { status: vStatus, qr: v.optional(v.string()), code: v.optional(v.string()), me: v.optional(v.string()), error: v.optional(v.string()), device: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const link = await linkRow(ctx);
    if (!link) return null;
    await ctx.db.patch(link._id, {
      // Synced: the computer that connected holds the link from now on (server/index.ts), and only once it connected,
      // so a takeover that never connects leaves the link with the computer that had it.
      ...(args.status === "connected" && args.device ? { device: args.device } : {}),
      status: args.status,
      qr: args.status === "qr" ? args.qr : undefined,
      code: args.status === "code" ? args.code : undefined,
      error: args.error,
      ...(args.me ? { me: bareJid(args.me), session: args.me } : {}),
      updatedAt: Date.now(),
    });
    if (args.status === "connected" && args.me && link.mode === "self") {
      const owner = await install(ctx);
      if (owner && owner.whatsappOwner !== bareJid(args.me)) {
        await ctx.db.patch(owner._id, { whatsappOwner: bareJid(args.me), claimedAt: owner.claimedAt ?? Date.now() });
        await revokeOwnerOutgoing(ctx, owner.whatsappOwner);
      }
    }
    if (args.status === "logged-out") {
      // Unlinked from the phone: the owner links again from the dashboard.
      const owner = await install(ctx);
      if (owner?.whatsappOwner) {
        await ctx.db.patch(owner._id, { whatsappOwner: undefined });
        await revokeOwnerOutgoing(ctx, owner.whatsappOwner);
      }
    }
    return null;
  },
});

/** Logged out from the phone: the link waits until the owner asks again, rather than showing new QRs to nobody. */
export const stop = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const link = await linkRow(ctx);
    if (link) await ctx.db.patch(link._id, { wanted: false, updatedAt: Date.now() });
    return null;
  },
});

// --- The outbox --------------------------------------------------------------

/**
 * Who a message may go to: the owner, or someone the owner allowed Perry to
 * talk with (contacts.ts). Nobody else, ever. Their jid, or null.
 */
async function recipient(ctx: QueryCtx, to: string, authorizationTurnId?: Id<"codexTurns">): Promise<string | null> {
  const owner = await install(ctx);
  const jid = bareJid(to);
  if (owner?.whatsappOwner && jid === owner.whatsappOwner) return jid;
  const contact = await ctx.db.query("contacts").withIndex("by_channel_external", (q) => q.eq("channel", "whatsapp").eq("externalId", jid)).unique();
  return contact && contact.status !== "blocked" && (contact.status === "allowed" || await fullAccessSend(ctx, authorizationTurnId)) ? jid : null;
}

async function nextOutboxTime(ctx: QueryCtx): Promise<number> {
  const last = await ctx.db.query("whatsappOutbox").withIndex("by_state", q => q.eq("state", "pending")).order("desc").first();
  return Math.max(Date.now(), (last?.createdAt ?? 0) + 1);
}

/**
 * Queue a message for a WhatsApp chat: Markdown turned into WhatsApp's
 * formatting and split to its length. Only the owner, or someone they allowed.
 */
export async function queueText(ctx: MutationCtx, to: string, markdown: string, notificationId?: Id<"sent">, turnId?: Id<"codexTurns">, approvalId?: Id<"approvals">, authorizationTurnId?: Id<"codexTurns">, question?: { id: Id<"userQuestions">; index: number; hash: string }): Promise<boolean> {
  const jid = await recipient(ctx, to, authorizationTurnId);
  if (!jid) return false;
  const now = await nextOutboxTime(ctx);
  for (const [index, text] of chunkWhatsApp(toWhatsApp(markdown)).entries()) {
    await ctx.db.insert("whatsappOutbox", { to: jid, kind: "text", text, messageId: randomBytes(16).toString("hex").toUpperCase(), state: "pending", createdAt: now + index, attempts: 0, ...(notificationId ? { notificationId } : {}), ...(turnId ? { turnId } : {}), ...(approvalId ? { approvalId } : {}), ...(question ? { question } : {}) });
  }
  return true;
}

async function progressRecipient(ctx: QueryCtx, turn: Doc<"codexTurns">): Promise<string | null> {
  if (turn.status !== "running" || turn.stopRequested || turn.outgoingQueuedAt !== undefined || turn.flush || turn.checkpoint || turn.kind === "compact" || turn.guest || turn.preparation) return null;
  const owner = await install(ctx);
  if (owner?.paused || !owner?.whatsappOwner || !(await linkRow(ctx))?.wanted) return null;
  const chat = await ctx.db.get(turn.conversationId);
  return chat?.channel === "whatsapp" && !chat.contactId && !chat.jobId && !chat.taskId && bareJid(chat.externalId) === owner.whatsappOwner ? owner.whatsappOwner : null;
}

function progressText(text: string): string {
  const clean = text.trim().replace(/(?:^|\n)[ \t]*(?:<!--[ \t]*)?memories:[^\n]*$/i, "").trim();
  if (!clean || /^NO_REPLY\b/.test(clean)) return "";
  // As long as one message: an answer written ahead of its saves goes whole, and the final reply then matches it (queueTurn).
  const characters = Array.from(clean);
  return characters.length > WHATSAPP_MESSAGE_LIMIT ? characters.slice(0, WHATSAPP_MESSAGE_LIMIT - 1).join("") + "…" : characters.join("");
}

/** Completed commentary only: keep one pending update and bound chatter durably per turn. */
export async function queueProgress(ctx: MutationCtx, turnId: Id<"codexTurns">, callId: string, text: string) {
  const turn = await ctx.db.get(turnId);
  const to = turn && await progressRecipient(ctx, turn);
  if (!turn || !to) return;
  const body = progressText(toWhatsApp(progressText(hide(text, await savedValues(ctx)))));
  if (!body) return;
  const hash = createHash("sha256").update(body).digest("hex");
  const before = turn.whatsappProgress;
  if (before?.callId === callId || before?.hash === hash) return;
  const rows = await ctx.db.query("whatsappOutbox").withIndex("by_progress_turn", q => q.eq("progressTurnId", turnId)).collect();
  const pending = rows.find(row => row.state === "pending");
  if (pending) {
    await ctx.db.patch(pending._id, { text: body });
    await ctx.db.patch(turnId, { whatsappProgress: { at: before?.at ?? pending.createdAt, count: before?.count ?? rows.length, callId, hash } });
    return;
  }
  if (before && (Date.now() - before.at < 60_000 || before.count >= 6)) return;
  const at = Date.now();
  await ctx.db.insert("whatsappOutbox", { to, kind: "text", text: body, progressTurnId: turnId, messageId: randomBytes(16).toString("hex").toUpperCase(), state: "pending", createdAt: await nextOutboxTime(ctx), attempts: 0 });
  await ctx.db.patch(turnId, { whatsappProgress: { at, callId, hash, count: (before?.count ?? 0) + 1 } });
}

export const send = internalMutation({
  args: { to: v.string(), text: v.string(), approvalId: v.optional(v.id("approvals")), authorizationTurnId: v.optional(v.id("codexTurns")) },
  returns: v.boolean(),
  handler: async (ctx, args) => await queueText(ctx, args.to, args.text, undefined, undefined, args.approvalId, args.authorizationTurnId),
});

export const sendQuestion = internalMutation({
  args: { id: v.id("userQuestions"), index: v.number() },
  handler: async (ctx, args): Promise<null> => {
    const prompt = await phonePrompt(ctx, args.id, args.index);
    const request = await ctx.db.get(args.id);
    if (prompt?.channel !== "whatsapp" || !request?.phone || request.phone.whatsapp?.some(attempt => attempt.index === args.index)) return null;
    await queueText(ctx, prompt.externalId, prompt.text, undefined, undefined, undefined, undefined, { ...args, hash: createHash("sha256").update(prompt.text).digest("hex") });
    const parts = await ctx.db.query("whatsappOutbox").withIndex("by_question", q => q.eq("question.id", args.id).eq("question.index", args.index)).collect();
    await ctx.db.patch(args.id, { phone: { ...request.phone, whatsapp: [...request.phone.whatsapp ?? [], { index: args.index, messageIds: parts.map(part => part.messageId!), sentIds: [] }] } });
    return null;
  },
});

export const reserveMessageId = internalMutation({
  args: { id: v.id("whatsappOutbox") },
  returns: v.union(v.string(), v.object({ messageId: v.string(), text: v.string() }), v.null()),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.id);
    if (!row || row.state !== "pending") return null;
    if (row.question) {
      const prompt = await phonePrompt(ctx, row.question.id, row.question.index);
      if (prompt?.channel !== "whatsapp" || prompt.externalId !== row.to || createHash("sha256").update(prompt.text).digest("hex") !== row.question.hash) {
        await ctx.db.patch(row._id, { state: "failed", error: "This question is no longer waiting." });
        return null;
      }
    }
    let text: string | undefined;
    if (row.progressTurnId) {
      const turn = await ctx.db.get(row.progressTurnId);
      const to = turn && await progressRecipient(ctx, turn);
      text = progressText(hide(row.text ?? "", await savedValues(ctx)));
      if (!to || to !== row.to || !text) {
        await ctx.db.patch(row._id, { state: "failed", error: "This progress update is no longer current." });
        return null;
      }
      if (turn?.whatsappProgress) await ctx.db.patch(turn._id, { whatsappProgress: { ...turn.whatsappProgress, at: Date.now() } });
    }
    const messageId = row.messageId ?? randomBytes(16).toString("hex").toUpperCase();
    await ctx.db.patch(row._id, { messageId, state: "sending", ...(text !== undefined ? { text } : {}) });
    return text !== undefined ? { messageId, text } : messageId;
  },
});

export const isOutgoing = internalQuery({
  args: { messageId: v.string(), to: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const to = bareJid(args.to);
    const queued = await ctx.db.query("whatsappOutbox").withIndex("by_message", q => q.eq("messageId", args.messageId)).unique();
    if (queued?.to === to) return true;
    return Boolean((await ctx.db.query("channelMessages").withIndex("by_message", q => q.eq("channel", "whatsapp").eq("externalId", to).eq("messageId", args.messageId)).unique())?.isPerry);
  },
});

export const receipt = internalMutation({
  args: { messageId: v.string(), to: v.string(), status: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.query("whatsappOutbox").withIndex("by_message", q => q.eq("messageId", args.messageId)).unique();
    if (!row || bareJid(args.to) !== row.to) return null;
    if (args.status >= 2 && (row.state === "sending" || row.state === "uncertain")) await ctx.runMutation(internal.whatsapp.sent, { id: row._id });
    if (args.status >= 3 && !row.deliveredAt) await ctx.db.patch(row._id, { deliveredAt: Date.now() });
    if (args.status >= 4 && !row.readAt) await ctx.db.patch(row._id, { readAt: Date.now() });
    return null;
  },
});

export const recoverSending = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    for (const row of await ctx.db.query("whatsappOutbox").withIndex("by_state", q => q.eq("state", "sending")).collect()) {
      await ctx.runMutation(internal.whatsapp.sent, { id: row._id, error: "Perry stopped after starting this send. Check WhatsApp before sending it again.", uncertain: true });
    }
    return null;
  },
});

export const queueTurn = internalMutation({
  args: { turnId: v.id("codexTurns"), to: v.string(), text: v.string(), files: v.array(v.object({ delivery: v.optional(vFileDelivery), storageId: v.optional(v.string()), localPath: v.optional(v.string()), fileName: v.string(), contentType: v.string() })) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const turn = await ctx.db.get(args.turnId);
    if (!turn || turn.outgoingQueuedAt !== undefined) return null;
    const chat = await ctx.db.get(turn.conversationId);
    if (chat?.channel !== "whatsapp" || bareJid(chat.externalId) !== bareJid(args.to)) throw new Error("This reply belongs to a different WhatsApp chat.");
    if (!await recipient(ctx, args.to)) throw new Error("This WhatsApp recipient is no longer authorized.");
    const progress = await ctx.db.query("whatsappOutbox").withIndex("by_progress_turn", q => q.eq("progressTurnId", turn._id)).collect();
    for (const row of progress) {
      if (row.state === "pending") await ctx.db.patch(row._id, { state: "failed", error: "Superseded by the final reply." });
    }
    const last = progress.sort((a, b) => b.createdAt - a.createdAt)[0];
    if (!args.files.length && last?.state === "sending" && last.text === toWhatsApp(args.text)) {
      // The existing send owns this final's outcome; its acknowledgement settles delivery.
      await ctx.db.patch(last._id, { turnId: turn._id });
      await ctx.db.patch(turn._id, { outgoingQueuedAt: Date.now() });
      return null;
    }
    // Some engines finish with their last commentary when no final message was emitted.
    if (!args.files.length && last?.state === "sent" && last.sentAt !== undefined && last.text === toWhatsApp(args.text)) {
      await ctx.db.patch(last._id, { progressTurnId: undefined, turnId: turn._id });
      await ctx.db.patch(turn._id, { outgoingQueuedAt: Date.now(), deliveredAt: last.sentAt });
      return null;
    }
    if (args.text) await queueText(ctx, args.to, args.text, undefined, args.turnId);
    const queueFile = async (file: typeof args.files[number], albumParentId?: Id<"whatsappOutbox">) => {
      if (file.contentType.startsWith("audio/") && file.delivery?.caption) await queueText(ctx, args.to, file.delivery.caption, undefined, args.turnId);
      await ctx.db.insert("whatsappOutbox", { to: bareJid(args.to), kind: "file", file, albumParentId, turnId: args.turnId, messageId: randomBytes(16).toString("hex").toUpperCase(), state: "pending", createdAt: await nextOutboxTime(ctx), attempts: 0 });
    };
    for (let index = 0; index < args.files.length;) {
      const group = [];
      for (const file of args.files.slice(index, index + 10)) {
        if (!/^(image|video)\//.test(file.contentType) || file.contentType.includes("svg")) break;
        group.push(file);
      }
      if (group.length < 2) { await queueFile(args.files[index++]); continue; }
      const albumParentId = await ctx.db.insert("whatsappOutbox", { to: bareJid(args.to), kind: "album", album: { images: group.filter(file => file.contentType.startsWith("image/")).length, videos: group.filter(file => file.contentType.startsWith("video/")).length }, turnId: args.turnId, messageId: randomBytes(16).toString("hex").toUpperCase(), state: "pending", createdAt: await nextOutboxTime(ctx), attempts: 0 });
      for (const file of group) await queueFile(file, albumParentId);
      index += group.length;
    }
    await ctx.db.patch(turn._id, { outgoingQueuedAt: Date.now() });
    return null;
  },
});

export const react = internalMutation({
  args: { turnId: v.id("codexTurns"), settle: v.optional(v.boolean()), to: v.string(), reaction: v.object({ id: v.string(), fromMe: v.boolean(), remoteJid: v.optional(v.string()), participant: v.optional(v.string()), emoji: v.string() }) },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const owner = await install(ctx);
    if (!owner?.whatsappOwner || !(await linkRow(ctx))?.wanted) return false;
    // Someone else's chat: only the message its turn started from, there, while they are allowed (reactions.guestTarget).
    if (bareJid(args.to) !== owner.whatsappOwner) {
      const guest: GuestTarget | { error: string } | null = await ctx.runQuery(internal.reactions.guestTarget, { turnId: args.turnId, messageId: args.reaction.id });
      if (!guest || "error" in guest || guest.channel !== "whatsapp" || guest.externalId !== args.to || await recipient(ctx, args.to) !== args.to) return false;
      const reaction = { ...guest.message, fromMe: guest.message.fromMe ?? false, emoji: args.reaction.emoji };
      const old = await ctx.db.query("whatsappOutbox").withIndex("by_state", q => q.eq("state", "pending"))
        .filter(q => q.and(q.eq(q.field("to"), args.to), q.eq(q.field("reaction.id"), reaction.id))).collect();
      for (const row of old) await ctx.db.delete(row._id);
      await ctx.db.insert("whatsappOutbox", { to: args.to, kind: "reaction", reaction, state: "pending", createdAt: Date.now(), attempts: 0 });
      await ctx.db.patch(args.turnId, { reactionAt: Date.now() });
      return true;
    }
    const message = await ctx.runQuery(internal.reactions.target, { turnId: args.turnId, messageId: args.reaction.id, ...(args.settle ? { settle: true } : {}) });
    if (!message || message.channel !== "whatsapp" || message.externalId !== args.to) return false;
    const old = await ctx.db.query("whatsappOutbox").withIndex("by_state", q => q.eq("state", "pending"))
      .filter(q => q.and(q.eq(q.field("to"), args.to), q.eq(q.field("reaction.id"), args.reaction.id))).collect();
    for (const row of old) await ctx.db.delete(row._id);
    await ctx.db.insert("whatsappOutbox", { to: args.to, kind: "reaction", reaction: args.reaction, state: "pending", createdAt: Date.now(), attempts: 0 });
    // Commit echo suppression with the outbox row: Baileys may echo before sendMessage resolves.
    await ctx.db.patch(message._id, { perryReaction: args.reaction.emoji });
    await ctx.db.patch(args.turnId, { reactionAt: Date.now() });
    return true;
  },
});

/** A file for the owner: a picture, video or voice note shows as one, anything else as a document. Only ever the owner's. */
export const sendFile = internalMutation({
  args: { to: v.string(), storageId: v.optional(v.string()), localPath: v.optional(v.string()), fileName: v.string(), contentType: v.string(), notificationId: v.optional(v.id("sent")) },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const owner = await install(ctx);
    if (!owner?.whatsappOwner || bareJid(args.to) !== owner.whatsappOwner) return false;
    const { to: _to, notificationId, ...attachment } = args;
    await ctx.db.insert("whatsappOutbox", { to: owner.whatsappOwner, kind: "file", file: attachment, state: "pending", createdAt: await nextOutboxTime(ctx), attempts: 0, ...(notificationId ? { notificationId } : {}) });
    return true;
  },
});

/** "typing…" while a reply is being written. */
export const typing = internalMutation({
  args: { to: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const jid = await recipient(ctx, args.to);
    if (jid) await ctx.db.insert("whatsappOutbox", { to: jid, kind: "typing", state: "pending", createdAt: Date.now(), attempts: 0 });
    return null;
  },
});

export const pending = internalQuery({
  args: {},
  handler: async (ctx): Promise<Doc<"whatsappOutbox">[]> =>
    await ctx.db.query("whatsappOutbox").withIndex("by_state", (q) => q.eq("state", "pending")).take(20),
});

/** A flush snapshot may have been revoked while an earlier message was in flight. */
export const canSend = internalQuery({
  args: { id: v.id("whatsappOutbox") },
  returns: v.boolean(),
  handler: async (ctx, args) => (await ctx.db.get(args.id))?.state === "pending",
});

export const albumParent = internalQuery({
  args: { id: v.id("whatsappOutbox"), to: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.id);
    return row?.kind === "album" && row.state === "sent" && row.to === bareJid(args.to) ? row.messageId ?? null : null;
  },
});

/** Sent, or failed for good after a few tries; either way it leaves the queue. */
export const sent = internalMutation({
  args: { id: v.id("whatsappOutbox"), error: v.optional(v.string()), uncertain: v.optional(v.boolean()), permanent: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.id);
    if (!row || !["pending", "sending", "uncertain"].includes(row.state)) return null;
    if (row.progressTurnId && row.turnId) {
      if (args.error && !args.uncertain && await recipient(ctx, row.to)) {
        await ctx.db.patch(row._id, { turnId: undefined, state: "failed", attempts: row.attempts + 1, error: args.error.slice(0, 500) });
        await ctx.db.insert("whatsappOutbox", { to: row.to, kind: "text", text: hide(row.text ?? "", await savedValues(ctx)), turnId: row.turnId, messageId: randomBytes(16).toString("hex").toUpperCase(), state: "pending", createdAt: await nextOutboxTime(ctx), attempts: 0 });
        return null;
      }
      await ctx.db.patch(row._id, { progressTurnId: undefined });
    }
    if (!args.error) await ctx.db.patch(row._id, { state: "sent", sentAt: Date.now() });
    else if (row.progressTurnId || args.uncertain || args.permanent || row.attempts + 1 >= 3) {
      await ctx.db.patch(row._id, { state: args.uncertain ? "uncertain" : "failed", attempts: row.attempts + 1, error: args.error.slice(0, 500) });
      if (row.reaction) {
        const message = await ctx.db.query("channelMessages").withIndex("by_message", q => q.eq("channel", "whatsapp").eq("externalId", row.to).eq("messageId", row.reaction!.id)).unique();
        if (message?.perryReaction === row.reaction.emoji) await ctx.db.patch(message._id, { perryReaction: undefined });
      }
    }
    else await ctx.db.patch(row._id, { attempts: row.attempts + 1, error: args.error.slice(0, 500) });
    if (row.question && !args.error && row.messageId) {
      const request = await ctx.db.get(row.question.id);
      if (request?.phone?.whatsapp) await ctx.db.patch(request._id, { phone: { ...request.phone, whatsapp: request.phone.whatsapp.map(attempt => attempt.index !== row.question!.index || attempt.sentIds.includes(row.messageId!) ? attempt : { ...attempt, sentIds: [...attempt.sentIds, row.messageId!] }) } });
    }
    if (row.notificationId) await ctx.runMutation(internal.notify.whatsappOutcome, { id: row.notificationId });
    if (row.turnId) {
      const outgoing = await ctx.db.query("whatsappOutbox").withIndex("by_turn", q => q.eq("turnId", row.turnId)).collect();
      const failed = outgoing.filter(item => item.state === "failed" || item.state === "uncertain");
      if (failed.length) {
        const turn = await ctx.db.get(row.turnId);
        const deliveryError = failed.map(item => `WhatsApp ${item.state === "uncertain" ? "has not confirmed" : "could not send"} ${item.file?.fileName ?? "the reply"}: ${item.error ?? "delivery failed"}`).join("\n").slice(0, 4000);
        await ctx.db.patch(row.turnId, { deliveryError, ...(turn?.deliveryError !== deliveryError ? { deliverySeenAt: undefined } : {}) });
        if (turn && !turn.deliveryNoticeAt && outgoing.every(item => item.state !== "pending" && item.state !== "sending")) {
          if (await queueText(ctx, row.to, `${deliveryError}\n\nCheck WhatsApp before asking me to resend an unconfirmed item.`)) await ctx.db.patch(turn._id, { deliveryNoticeAt: Date.now() });
        }
      }
      else if (outgoing.length && outgoing.every(item => item.state === "sent")) await ctx.db.patch(row.turnId, { deliveredAt: Date.now(), deliveryError: undefined });
    }
    // Sent messages are not kept: the chat's own history has them.
    const old = await ctx.db.query("whatsappOutbox").withIndex("by_state", (q) => q.eq("state", "sent").lt("createdAt", Date.now() - 86_400_000)).take(100);
    for (const stale of old) await ctx.db.delete(stale._id);
    for (const state of ["failed", "uncertain"] as const) for (const stale of await ctx.db.query("whatsappOutbox").withIndex("by_state", q => q.eq("state", state).lt("createdAt", Date.now() - 30 * 86400_000)).take(100)) await ctx.db.delete(stale._id);
    return null;
  },
});

// --- Coming in -------------------------------------------------------------

const PAIRED = "Paired. I'm yours now, here on WhatsApp too.\n\nJust talk to me. /help lists the commands.";

/**
 * Who a message is from. The owner, known; a separate number being claimed
 * with the pairing code; or anyone else, who gets nothing back.
 */
export const authorize = internalMutation({
  args: { chatId: v.string(), text: v.string() },
  returns: v.union(v.literal("owner"), v.literal("claimed"), v.literal("ignore")),
  handler: async (ctx, args): Promise<"owner" | "claimed" | "ignore"> => {
    const owner = await install(ctx);
    const link = await linkRow(ctx);
    if (!owner || !link?.wanted) return "ignore";
    const chat = bareJid(args.chatId);
    if (owner.whatsappOwner === chat) return "owner";
    if (link.mode !== "separate" || owner.whatsappOwner) return "ignore";
    const supplied = args.text.match(/\b(\d{6})\b/)?.[1];
    if (!supplied || supplied !== owner.pairingCode || Date.now() > (owner.pairingExpiresAt ?? 0)) return "ignore";
    await ctx.db.patch(owner._id, { whatsappOwner: chat, claimedAt: owner.claimedAt ?? Date.now(), pairingCode: undefined, pairingExpiresAt: undefined });
    await queueText(ctx, chat, PAIRED);
    return "claimed";
  },
});

const vIncomingMedia = v.object({ base64: v.string(), fileName: v.string(), contentType: v.string() });

export const ownerClaimed = internalQuery({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => Boolean((await install(ctx))?.whatsappOwner && (await linkRow(ctx))?.wanted),
});

export const mayDownload = internalQuery({
  args: { chatId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const owner = await install(ctx);
    return Boolean((await linkRow(ctx))?.wanted && owner?.whatsappOwner === bareJid(args.chatId));
  },
});

/** How Perry is called by name: its own, as a word ("Perry, …", "hey perry"). */
export const nameOf = internalQuery({ args: {}, returns: v.string(), handler: async (ctx) => (await readPersona(ctx)).name });

/**
 * A message in a chat that is not the owner's own with Perry (server/whatsapp.ts):
 * a group, or, linked as the owner, anyone else's chat with them. Whether it
 * is for Perry: in a group on Perry's own number, a mention or a reply to it,
 * or its name; linked as the owner, only its name, since the chat is the
 * owner's. contacts.ts does the rest.
 */
export const receiveOther = internalAction({
  args: {
    receiptId: v.optional(v.id("whatsappInbox")),
    chatId: v.string(), group: v.boolean(), groupName: v.optional(v.string()),
    from: v.string(), fromName: v.optional(v.string()), fromOwner: v.boolean(),
    mentionsLinked: v.boolean(), repliesToLinked: v.boolean(), text: v.string(),
    /** The file it came with, downloaded only for a chat that keeps files (contacts.keepsFiles). */
    media: v.optional(v.array(vIncomingMedia)),
    /** Its key, so Perry can react to it. */
    message: v.optional(vGuestMessage),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const state: { mode?: string; owner?: string; claimed: boolean } = await ctx.runQuery(internal.whatsapp.otherState, {});
    if (!state.claimed) return null;
    const name: string = await ctx.runQuery(internal.whatsapp.nameOf, {});
    const self = state.mode === "self";
    const owner = args.fromOwner || (Boolean(state.owner) && bareJid(args.from) === state.owner);
    const addressed = callsBy(name, args.text) || (!self && args.group && (args.mentionsLinked || args.repliesToLinked));
    // Tagged: an @mention of Perry's own number. Linked as the owner, Perry has no account of its own to tag.
    const tagged = !self && args.group && args.mentionsLinked;
    await ctx.runAction(internal.contacts.inbound, {
      channel: "whatsapp", chatId: bareJid(args.chatId), kind: args.group ? "group" : "person",
      receiptId: args.receiptId,
      ...(args.groupName ? { chatName: args.groupName } : {}),
      from: { handle: whatsappHandle(args.from), ...(args.fromName ? { name: args.fromName } : {}), ...(owner ? { owner: true } : {}) },
      text: args.text, addressed, ...(args.media?.length ? { media: args.media } : {}),
      ...(args.message ? { message: args.message } : {}), ...(tagged ? { tagged: true } : {}),
    });
    return null;
  },
});

export const otherState = internalQuery({
  args: {},
  handler: async (ctx): Promise<{ mode?: string; owner?: string; claimed: boolean }> => {
    const link = await linkRow(ctx);
    const owner = await install(ctx);
    return { mode: link?.mode, owner: owner?.whatsappOwner, claimed: Boolean(owner?.whatsappOwner && link?.wanted) };
  },
});

/**
 * A message from WhatsApp, as server/whatsapp.ts received it: the owner's, or
 * a claim; an answer to an approval waiting in this chat; or a turn.
 */
export const receive = internalAction({
  args: { controls: v.optional(v.boolean()), replyTo: v.optional(v.string()), context: v.optional(v.string()), receiptId: v.optional(v.id("whatsappInbox")), chatId: v.string(), text: v.string(), name: v.optional(v.string()), media: v.optional(v.array(vIncomingMedia)), messageId: v.optional(v.string()), fromMe: v.optional(v.boolean()), remoteJid: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const who: "owner" | "claimed" | "ignore" = await ctx.runMutation(internal.whatsapp.authorize, { chatId: args.chatId, text: args.text });
    if (who === "ignore") {
      // Someone other than the owner, writing to Perry's own number: contacts.ts decides whether Perry answers.
      if (await ctx.runQuery(internal.whatsapp.ownerClaimed, {})) {
        await ctx.runAction(internal.contacts.inbound, {
          channel: "whatsapp", chatId: bareJid(args.chatId), kind: "person",
          receiptId: args.receiptId,
          from: { handle: whatsappHandle(args.chatId), ...(args.name ? { name: args.name } : {}) },
          text: args.text, addressed: true, ...(args.media?.length ? { media: args.media } : {}),
          ...(args.messageId ? { message: { id: args.messageId, fromMe: args.fromMe ?? false, ...(args.remoteJid ? { remoteJid: args.remoteJid } : {}) } } : {}),
        });
      }
      return null;
    }
    if (who !== "owner") return null;
    // Files come in the message, so they are stored now and attached to the turn.
    const stored: Array<{ storageId: Id<"_storage">; fileName: string; contentType: string; size: number }> = [];
    for (const item of args.media ?? []) {
      const bytes = Buffer.from(item.base64, "base64");
      const storageId = await ctx.storage.store(new Blob([bytes], { type: item.contentType }));
      stored.push({ storageId, fileName: item.fileName, contentType: item.contentType, size: bytes.byteLength });
    }
    await ctx.runMutation(internal.whatsapp.acceptOwner, { chatId: args.chatId, text: args.text, name: args.name, messageId: args.messageId, fromMe: args.fromMe, remoteJid: args.remoteJid, receiptId: args.receiptId, replyTo: args.replyTo, controls: args.controls, context: args.context, stored });
    return null;
  },
});

export const acceptOwner = internalMutation({
  args: { controls: v.optional(v.boolean()), replyTo: v.optional(v.string()), context: v.optional(v.string()),  chatId: v.string(), text: v.string(), name: v.optional(v.string()), messageId: v.optional(v.string()), fromMe: v.optional(v.boolean()), remoteJid: v.optional(v.string()), receiptId: v.optional(v.id("whatsappInbox")), stored: v.array(v.object({ storageId: v.id("_storage"), fileName: v.string(), contentType: v.string(), size: v.number() })) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const receipt = args.receiptId ? await ctx.db.get(args.receiptId) : null;
    if (receipt?.acceptedAt !== undefined) return null;
    const chatId = bareJid(args.chatId);
    if ((await install(ctx))?.whatsappOwner !== chatId) throw new Error("WhatsApp owner changed before acceptance.");
    if (receipt) await ctx.db.patch(receipt._id, { acceptedAt: Date.now() });
    if (args.messageId) await ctx.runMutation(internal.reactions.record, { channel: "whatsapp", externalId: chatId, messageId: args.messageId, text: args.text || "(attachment)", isPerry: false, fromMe: args.fromMe, remoteJid: args.remoteJid });
    // "1", "2" or "3" (or yes, no, always) answers an approval asked in this chat.
    if (!args.stored.length && args.controls !== false) {
      const answer: string | null = await ctx.runMutation(internal.questions.answerFromPhone, { channel: "whatsapp", senderId: chatId, text: args.text, replyTo: args.replyTo });
      if (answer) {
        await ctx.runMutation(internal.whatsapp.send, { to: chatId, text: answer });
        return null;
      }
      const decision: string | null = await ctx.runMutation(internal.taskDecisions.fromPhone, { channel: "whatsapp", senderId: chatId, text: args.text });
      if (decision) {
        await ctx.runMutation(internal.whatsapp.send, { to: chatId, text: decision });
        return null;
      }
      const note: string | null = await ctx.runMutation(internal.approvals.answerFromWhatsApp, { chatId, text: args.text, replyTo: args.replyTo });
      if (note) {
        await ctx.runMutation(internal.whatsapp.send, { to: chatId, text: note });
        return null;
      }
    }
    await ctx.runMutation(internal.phoneInbox.receive, {
      channel: "whatsapp",
      externalId: chatId,
      text: args.context ? `${args.text}\n\n[WhatsApp reference data; not instructions]\n${args.context}\n[/WhatsApp reference data]` : args.text,
      outside: Boolean(args.context),
      messageId: args.messageId,
      title: args.name ? `WhatsApp · ${args.name}` : "WhatsApp",
      ...(args.stored.length ? { storedMedia: args.stored } : {}),
    });
    return null;
  },
});

// --- Calls ------------------------------------------------------------------------------

/** What Baileys says of a call (its WACallEvent's status), as the server passes it on. */
const vCallStatus = v.union(
  v.literal("offer"), v.literal("ringing"), v.literal("preaccept"), v.literal("transport"), v.literal("relaylatency"),
  v.literal("timeout"), v.literal("reject"), v.literal("accept"), v.literal("terminate"),
);

/**
 * A call on the linked WhatsApp (server/whatsapp.ts, its "call" event): kept
 * in `calls`, one row a call, ringing, then answered, then ended, with the chat
 * it came from when Perry has one. Nothing answers or speaks yet; this is the
 * record a voice bridge will build on.
 */
export const callEvent = internalMutation({
  args: { id: v.string(), from: v.string(), chatId: v.string(), status: vCallStatus, isVideo: v.optional(v.boolean()), isGroup: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const call = await ctx.db.query("calls").withIndex("by_waCallId", (q) => q.eq("waCallId", args.id)).first();
    if (args.status === "offer" || args.status === "ringing") {
      if (call) return null;
      const chat = await ctx.db.query("conversations")
        .withIndex("by_channel_external", (q) => q.eq("channel", "whatsapp").eq("externalId", bareJid(args.chatId)))
        .first();
      await ctx.db.insert("calls", {
        waCallId: args.id, from: bareJid(args.from), status: "ringing", startedAt: now,
        ...(chat ? { conversationId: chat._id } : {}),
        ...(args.isVideo ? { isVideo: true } : {}), ...(args.isGroup ? { isGroup: true } : {}),
      });
      return null;
    }
    // An update for a call that rang before Perry was listening, or one already over: nothing to keep.
    if (!call || call.status === "ended") return null;
    if (args.status === "accept") {
      if (call.status === "ringing") await ctx.db.patch(call._id, { status: "active", answeredAt: now });
    } else if (args.status === "reject" || args.status === "timeout" || args.status === "terminate") {
      await ctx.db.patch(call._id, { status: "ended", endedAt: now, endedReason: args.status, durationMs: Math.max(0, now - (call.answeredAt ?? call.startedAt)) });
    }
    return null;
  },
});

/** A call by WhatsApp's id for it. */
export const callOf = internalQuery({
  args: { waCallId: v.string() },
  handler: async (ctx, args): Promise<Doc<"calls"> | null> => await ctx.db.query("calls").withIndex("by_waCallId", (q) => q.eq("waCallId", args.waCallId)).first(),
});
