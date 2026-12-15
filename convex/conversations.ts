import { modelPicked } from "./writing";
import { v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { defaultAccess, engineFor } from "./installation";
import { vAccess, vChannel, vEngine } from "./schema";
import { deleteThread } from "./lib/agent";
import { FORGET_SESSION, pickPatch } from "./engines";
import { accessChanged } from "./approvals";
import { ArgumentError } from "../server/validate";

/**
 * Rewind a web chat for a regenerate or an edit: its engine session has seen
 * the turns being replaced and cannot drop them, so the next turn starts a
 * fresh session seeded with the chat's remaining history.
 */
export const rewind = internalMutation({
  args: { id: v.id("conversations") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const chat = await ctx.db.get(args.id);
    if (!chat) throw new Error("This chat was deleted.");
    if ((chat.pendingTurns ?? 0) > 0) throw new ArgumentError("Wait for the reply to finish, or stop it first.");
    for (const status of ["running", "queued"] as const) {
      if (await ctx.db.query("codexTurns").withIndex("by_conversation_status", (q) => q.eq("conversationId", args.id).eq("status", status)).first()) {
        throw new ArgumentError("Wait for the reply to finish, or stop it first.");
      }
    }
    await ctx.db.patch(args.id, {
      ...FORGET_SESSION,
      pendingTurns: 1,
      lastMessageAt: Date.now(),
    });
    return null;
  },
});

/** A chat's model, set with /model. Unset means its engine's default; another engine's moves the chat there. */
export const setModel = internalMutation({
  args: { id: v.id("conversations"), model: v.optional(v.string()), engine: v.optional(vEngine), picked: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const chat = await ctx.db.get(args.id);
    if (!chat) return null;
    if (args.picked) await modelPicked(ctx, chat, args.engine ?? chat.engine, args.model);
    await ctx.db.patch(args.id, pickPatch(chat, args.model, args.engine, await engineFor(ctx, chat)));
    return null;
  },
});

/** A chat's thinking level, set with /think. Unset means the model's default. */
export const setEffort = internalMutation({
  args: { id: v.id("conversations"), effort: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const chat = await ctx.db.get(args.id);
    if (chat) await ctx.db.patch(args.id, { effort: args.effort || (chat.taskId ? "" : undefined) });
    return null;
  },
});

/** A chat's access, set with /access. It applies at once, to a reply already running too. */
export const setAccess = internalMutation({
  args: { id: v.id("conversations"), access: vAccess },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch(args.id, { access: args.access });
    await accessChanged(ctx, args.id, args.access);
    return null;
  },
});

/** Chats with messages since a time, leaving out the chats where jobs report. */
export const activeSince = internalQuery({
  args: { since: v.number() },
  handler: async (ctx, args) => (await ctx.db.query("conversations").collect())
    // A project's chats keep their memory to the project, so the day's summary into everyone's notes leaves them out; and
    // a chat with someone else is theirs, not the owner's life, and what they say must never become the owner's memory.
    .filter((chat) => chat.lastMessageAt >= args.since && !chat.jobId && !chat.projectId && !chat.project && !chat.contactId)
    .sort((a, b) => b.lastMessageAt - a.lastMessageAt)
    .slice(0, 40)
    .map((chat) => ({ id: chat._id, title: chat.title ?? "Untitled chat", channel: chat.channel })),
});

export const getByExternalId = internalQuery({
  args: { channel: vChannel, externalId: v.string() },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("conversations")
      .withIndex("by_channel_external", (q) =>
        q.eq("channel", args.channel).eq("externalId", args.externalId),
      )
      .unique();
  },
});

/**
 * The assistant wrote to this chat on its own (a job's result, an alert). The
 * Codex thread behind the chat never saw it, so it is kept here for the next
 * turn (brain.handleTurn): a reply like "fine, Tuesday" then has its question.
 */
export const noteUnprompted = internalMutation({
  args: { id: v.id("conversations"), text: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const chat = await ctx.db.get(args.id);
    if (!chat) return null;
    const unprompted = [...(chat.unprompted ?? []), { at: Date.now(), text: args.text.slice(0, 2000) }].slice(-5);
    // It is the newest thing in the chat, so the chat rises and shows as unread.
    await ctx.db.patch(args.id, { unprompted, lastMessageAt: Date.now() });
    return null;
  },
});

/** The next turn has been told what was sent; only what arrived after it stays. */
export const clearUnprompted = internalMutation({
  args: { id: v.id("conversations"), through: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const chat = await ctx.db.get(args.id);
    if (!chat?.unprompted) return null;
    const left = chat.unprompted.filter((message) => message.at > args.through);
    await ctx.db.patch(args.id, { unprompted: left.length ? left : undefined });
    return null;
  },
});

/**
 * Create the conversation row for an already-created agent thread.
 *
 * Re-checks for an existing row first: two messages arriving at once would
 * otherwise each create a thread and the history would fork silently. The
 * loser's thread is left orphaned, which is cheap and harmless.
 */
export const create = internalMutation({
  args: {
    channel: vChannel,
    externalId: v.string(),
    threadId: v.string(),
    title: v.optional(v.string()),
    /** A chat with someone other than the owner (contacts.ts): sealed off, and never the owner's. */
    contactId: v.optional(v.id("contacts")),
  },
  returns: v.id("conversations"),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("conversations")
      .withIndex("by_channel_external", (q) =>
        q.eq("channel", args.channel).eq("externalId", args.externalId),
      )
      .unique();
    if (existing) {
      if (args.contactId && !existing.contactId) await ctx.db.patch(existing._id, { contactId: args.contactId });
      return existing._id;
    }

    return await ctx.db.insert("conversations", {
      channel: args.channel,
      externalId: args.externalId,
      threadId: args.threadId,
      title: args.title,
      access: await defaultAccess(ctx),
      lastMessageAt: Date.now(),
      ...(args.contactId ? { contactId: args.contactId } : {}),
    });
  },
});


/** A checkpoint is on its way because the thread filled up; not again until Codex has compacted it. */
export const markCheckpointed = internalMutation({
  args: { id: v.id("conversations") },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (await ctx.db.get(args.id)) await ctx.db.patch(args.id, { checkpointedAt: Date.now() });
    return null;
  },
});

export const touch = internalMutation({
  args: { id: v.id("conversations") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch(args.id, { lastMessageAt: Date.now() });
    return null;
  },
});

/** An outbox entry is only a stand-in; past this it is taken to be lost, and dropped. */
export const OUTBOX_TTL_MS = 30 * 60_000;

/** Take a sent message out of the chat's outbox, now that a turn or the history has it. */
export async function takeFromOutbox(ctx: MutationCtx, chat: Doc<"conversations"> | null, text: string) {
  if (!chat?.outbox?.length) return;
  // Match the same fresh reservation admission counted, even when an older
  // identical prompt expired before this handoff. Use one cutoff for both.
  const cutoff = Date.now() - OUTBOX_TTL_MS;
  const at = chat.outbox.findIndex((entry) => entry.text === text && entry.at > cutoff);
  const fresh = chat.outbox.filter((entry, index) => index !== at && entry.at > cutoff);
  if (fresh.length !== chat.outbox.length) await ctx.db.patch(chat._id, { outbox: fresh.length ? fresh : undefined });
}

export const finishWebTurn = internalMutation({
  /** The message the turn was for, when it never became a turn. */
  args: { id: v.id("conversations"), prompt: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const chat = await ctx.db.get(args.id);
    // Only a web chat counts what it sent; a message the web app sent into a Telegram or WhatsApp chat has an outbox entry only.
    if (chat?.channel === "web") await ctx.db.patch(args.id, { pendingTurns: Math.max(0, (chat.pendingTurns ?? 0) - 1) });
    if (chat && args.prompt !== undefined) await takeFromOutbox(ctx, await ctx.db.get(args.id), args.prompt);
    return null;
  },
});

/** The chats the web app lists: its own, and the owner's Telegram and WhatsApp chats. Newest first. */
export const listDashboard = internalQuery({
  args: {},
  handler: async (ctx): Promise<Doc<"conversations">[]> => (await Promise.all((["web", "telegram", "whatsapp"] as const).map((channel) =>
    ctx.db.query("conversations").withIndex("by_channel_last", (q) => q.eq("channel", channel)).order("desc").collect(),
  ))).flat().sort((a, b) => b.lastMessageAt - a.lastMessageAt),
});

export const listWeb = internalQuery({
  args: {},
  handler: async (ctx): Promise<import("./_generated/dataModel").Doc<"conversations">[]> => await ctx.db.query("conversations")
    .withIndex("by_channel_last", (q) => q.eq("channel", "web"))
    .order("desc")
    .collect(),
});

export const getById = internalQuery({
  args: { id: v.id("conversations") },
  handler: async (ctx, args) => await ctx.db.get(args.id),
});

export const getWebById = internalQuery({
  args: { id: v.id("conversations") },
  handler: async (ctx, args) => {
    const chat = await ctx.db.get(args.id);
    return chat?.channel === "web" ? chat : null;
  },
});

export const createBranch = internalMutation({
  args: {
    parentId: v.id("conversations"),
    threadId: v.string(),
    title: v.string(),
    messageId: v.string(),
  },
  returns: v.id("conversations"),
  handler: async (ctx, args) => {
    const parent = await ctx.db.get(args.parentId);
    if (parent?.channel !== "web") throw new Error("Source chat was deleted.");
    return await ctx.db.insert("conversations", {
      channel: "web",
      externalId: `session:${args.threadId}`,
      threadId: args.threadId,
      // On the parent's engine, as its model is one of that engine's.
      ...(parent.engine ? { engine: parent.engine } : {}),
      model: parent.model,
      effort: parent.effort,
      access: parent.access,
      title: args.title,
      lastMessageAt: Date.now(),
      parentConversationId: parent._id,
      branchedFromMessageId: args.messageId,
      // A branch of a project's chat is in the project too.
      ...(parent.projectId ? { projectId: parent.projectId } : {}),
    });
  },
});

export const attachmentsForConversation = internalQuery({
  args: { id: v.id("conversations") },
  handler: async (ctx, args) => await ctx.db.query("chatAttachments")
    .withIndex("by_conversation", (q) => q.eq("conversationId", args.id))
    .collect(),
});

export const copyAttachments = internalMutation({
  args: { sourceId: v.id("conversations"), targetId: v.id("conversations"), messageKeys: v.array(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const keys = new Set(args.messageKeys);
    const attachments = await ctx.db.query("chatAttachments")
      .withIndex("by_conversation", (q) => q.eq("conversationId", args.sourceId))
      .collect();
    for (const attachment of attachments) {
      if (!keys.has(attachment.messageKey)) continue;
      await ctx.db.insert("chatAttachments", {
        conversationId: args.targetId,
        messageKey: attachment.messageKey,
        screenshot: attachment.screenshot,
        storageId: attachment.storageId,
        localPath: attachment.localPath,
        libraryId: attachment.libraryId,
        originPath: attachment.originPath,
        originRunnerId: attachment.originRunnerId,
        fileName: attachment.fileName,
        contentType: attachment.contentType,
        size: attachment.size,
        createdAt: Date.now(),
        ...(attachment.position !== undefined ? { position: attachment.position } : {}),
        ...(attachment.removedAt ? { removedAt: attachment.removedAt } : {}),
      });
    }
    return null;
  },
});

/**
 * A web chat is busy while its /reset flush runs, like any turn, so nothing is
 * sent into the history being summarised. Telegram chats queue behind it.
 */
export const beginReset = internalMutation({
  args: { id: v.id("conversations") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const chat = await ctx.db.get(args.id);
    if (!chat) throw new Error("This chat was deleted.");
    if (chat.channel !== "web") return null;
    if ((chat.pendingTurns ?? 0) > 0) throw new Error("Wait for the reply to finish, or stop it first.");
    await ctx.db.patch(args.id, { pendingTurns: 1, lastMessageAt: Date.now() });
    return null;
  },
});

/**
 * Start the chat afresh on a new agent thread and a new engine session, and
 * delete the old messages. Memories survive on purpose: reset clears the
 * conversation, not what Assistant knows.
 */
export const clearThread = internalMutation({
  args: { id: v.id("conversations"), threadId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const chat = await ctx.db.get(args.id);
    if (!chat) return null;
    if (chat.threadId !== args.threadId) {
      await deleteThread(ctx, chat.threadId);
    }
    await ctx.db.patch(args.id, {
      threadId: args.threadId,
      ...FORGET_SESSION,
      followUp: undefined,
      recallDigest: undefined,
      lastMessageAt: Date.now(),
      ...(chat.channel === "web" && !chat.jobId ? { title: "New chat" } : {}),
    });
    return null;
  },
});

export const stats = internalQuery({
  args: { id: v.id("conversations") },
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.id);
    if (!conversation) return null;

    const runs = await ctx.db
      .query("runs")
      .withIndex("by_conversation", (q) => q.eq("conversationId", args.id))
      .order("desc")
      .take(50);

    return {
      threadId: conversation.threadId,
      recentRuns: runs.length,
      lastError: runs.find((r) => r.status === "error")?.error,
    };
  },
});

export const list = internalQuery({
  args: {},
  handler: async (ctx) => {
    return await ctx.db.query("conversations").order("desc").collect();
  },
});
