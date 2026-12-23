import { rmSync, statSync } from "node:fs";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { assertDashboardKey } from "./lib/auth";
import { deleteThread } from "./lib/agent";
import { ArgumentError } from "../server/validate";
import { APPROVAL_TTL_MS } from "./approvals";
import { chatDeleted, chatPurged, ours, storedElsewhere } from "./library";
import { cancelTitle } from "./titles";
import { reroute } from "./workers";

/**
 * Settled chats, after T3 Code's settled threads (apps/server/src/orchestration-v2/ThreadSettlementService.ts):
 * a chat whose work is done folds under Settled in the dashboard's and the phone's lists, out of the way but a tap
 * from coming back. The owner settles a chat (with Undo, no confirmation), an agent settles its own when the
 * owner's request is done (tools.ts, settle_chat), and Perry settles a chat that sat idle for the owner's number of
 * days (7 unless changed, T3's default). Anything new in a settled chat, a message from anyone, brings it back:
 * a chat counts as settled only while settledAt is at or after its lastMessageAt, so no writer has to remember to
 * unsettle it. A chat with something still open (a reply running or queued, an approval or a question waiting, a
 * background task, a terminal or a computer operation) is never settled; the owner is told why.
 *
 * Beyond T3, which only cleans up a settled thread's worktree: when the owner turns it on, a settled chat is
 * deleted for good after that many more days, with everything it owns (purgeChat), to free the space.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** T3's sidebarAutoSettleAfterDays: on by default, 1 to 90 days. */
export const DEFAULT_AUTO_SETTLE_DAYS = 7;
export const AUTO_SETTLE_DAYS = { min: 1, max: 90 } as const;
/** Deleting settled chats is off until the owner picks a number of days. */
export const DELETE_SETTLED_DAYS = { min: 1, max: 365 } as const;
/** How many chats one clean-up deletes before it lets the rest wait for the next. */
const DELETES_PER_SWEEP = 100;
/** A breath between two deletions, so a long clean-up never crowds out the owner's own work. */
const DELETE_PAUSE_MS = 200;
const SETTLE_BATCH = 100;

const LISTED = ["web", "telegram", "whatsapp"] as const;
const APP_NAME = { web: "Untitled chat", telegram: "Telegram", whatsapp: "WhatsApp" } as const;
const titleOf = (chat: Doc<"conversations">) => chat.title ?? APP_NAME[chat.channel as keyof typeof APP_NAME] ?? "Chat";

type Reader = Pick<QueryCtx, "db">;

/** Settled, and nothing newer has happened in it since. */
export const isSettled = (chat: Pick<Doc<"conversations">, "settledAt" | "lastMessageAt">) =>
  chat.settledAt !== undefined && chat.settledAt >= chat.lastMessageAt;

/**
 * A chat Perry may settle by itself and later delete: one of the owner's own web chats at the top of the list. Not a
 * pinned one, one kept out by the owner, a job's or a background task's chat, an agent's chat under another, or a
 * chat with someone else.
 */
export const automatic = (chat: Doc<"conversations">) =>
  chat.channel === "web" && chat.pinnedAt === undefined && chat.autoSettleOff === undefined && !chat.parentConversationId
  && !chat.taskId && !chat.providerAgent && !chat.jobId && !chat.contactId;

/** The owner's choices, with the defaults filled in. */
export async function retention(ctx: Reader) {
  const install = await ctx.db.query("installation").first();
  return {
    autoSettleDays: install?.autoSettleDays === undefined ? DEFAULT_AUTO_SETTLE_DAYS : install.autoSettleDays,
    deleteSettledDays: install?.deleteSettledDays ?? null,
    lastCleanup: install?.settledCleanup ?? null,
  };
}

/** When a settled chat goes for good, or undefined when it never will. */
export const deletesAt = (chat: Doc<"conversations">, deleteSettledDays: number | null) =>
  deleteSettledDays && isSettled(chat) && automatic(chat) ? chat.settledAt! + deleteSettledDays * DAY_MS : undefined;

/** A Riff document's editing chat belongs to its document, not to the lists. */
const riffChat = async (ctx: Reader, id: Id<"conversations">) =>
  Boolean(await ctx.db.query("notes").withIndex("by_live_chat", (q) => q.eq("liveChatId", id)).first());

/**
 * What keeps this chat open, in words for the owner, or null when nothing does. `turn` is a turn ending now (an
 * agent settling its own chat), which does not count.
 */
export async function holdsOpen(ctx: Reader, chat: Doc<"conversations">, turn?: Id<"codexTurns">): Promise<string | null> {
  // What waits on the owner first: a reply stuck on an approval is also still running, and the approval is what to answer.
  const asking = (await ctx.db.query("approvals").withIndex("by_connected_request", (q) => q.eq("conversationId", chat._id)).collect())
    .some((row) => (row.status === "pending" || row.status === "reviewing") && row.createdAt > Date.now() - APPROVAL_TTL_MS);
  if (asking) return "This chat is waiting for your approval. Answer it first.";
  if (await ctx.db.query("userQuestions").withIndex("by_chat", (q) => q.eq("conversationId", chat._id).eq("status", "pending")).first()) {
    return "Perry asked you something here. Answer it first.";
  }
  if (!turn && (chat.pendingTurns ?? 0) > 0) return "Perry is still replying here. Settle it once the reply is done.";
  if (turn && (chat.pendingTurns ?? 0) > 0) return "Another message is waiting here.";
  for (const status of ["running", "queued"] as const) {
    const busy = (await ctx.db.query("codexTurns").withIndex("by_conversation_status", (q) => q.eq("conversationId", chat._id).eq("status", status)).collect())
      .some((row) => row._id !== turn && row.kind !== "compact" && !row.flush && !row.checkpoint);
    if (busy) return status === "running" ? "Perry is still replying here. Settle it once the reply is done." : "A message is waiting to be answered here.";
  }
  const task = chat.taskId ? await ctx.db.get(chat.taskId) : null;
  if (task && (task.status === "queued" || task.status === "running" || task.status === "blocked")) return "This chat's background task is still going.";
  // A task started from this chat (start_task) reports back to it.
  for await (const started of ctx.db.query("tasks").withIndex("by_origin", (q) => q.eq("origin", chat._id))) {
    if (started.status === "queued" || started.status === "running" || started.status === "blocked") return "A task started from this chat is still going.";
  }
  if (chat.providerAgent?.status === "running") return "This agent is still working.";
  if ((await ctx.db.query("terminalSessions").withIndex("by_chat", (q) => q.eq("conversationId", chat._id)).collect()).some((row) => row.status === "running")) {
    return "A terminal is still running in this chat.";
  }
  if ((await ctx.db.query("machineRequests").withIndex("by_chat", (q) => q.eq("conversationId", chat._id)).collect()).some((row) => row.status === "running" || row.status === "queued")) {
    return "A computer operation is still running for this chat.";
  }
  if (await riffChat(ctx, chat._id)) return "This chat belongs to a Riff document.";
  return null;
}

/** One of the owner's listed chats, by an id that may be stale; settling a chat already deleted says so plainly. */
async function listedChat(ctx: Reader, raw: string): Promise<Doc<"conversations">> {
  const id = ctx.db.normalizeId("conversations", raw);
  const chat = id ? await ctx.db.get(id) : null;
  if (!chat || !(LISTED as readonly string[]).includes(chat.channel)) throw new ArgumentError("This chat was deleted.");
  return chat;
}

/** Who did it, as settledBy says: the owner on a paired app names the app. */
async function ownerOn(ctx: Reader, device: Id<"petDevices"> | undefined): Promise<NonNullable<Doc<"conversations">["settledBy"]>> {
  const found = device ? await ctx.db.get(device) : null;
  return { by: "owner", ...(found ? { device: found._id, name: found.name } : {}) };
}

/**
 * Where to go once this chat is settled (settle and advance): the next chat down the list that is still open, in
 * the same project folder (or out of every project), else the one above it, else none (a new chat).
 */
async function nextOpen(ctx: Reader, chat: Doc<"conversations">): Promise<Id<"conversations"> | null> {
  const candidate = async (other: Doc<"conversations">) => other._id !== chat._id && !isSettled(other) && other.projectId === chat.projectId
    && !other.parentConversationId && !other.taskId && !other.providerAgent && !other.contactId && !(other.jobId && (await ctx.db.get(other.jobId))?.builtin)
    && !await riffChat(ctx, other._id);
  for (const direction of ["older", "newer"] as const) {
    let best: Doc<"conversations"> | null = null;
    // Inclusive bounds: a chat at the same moment counts as older (the chat itself is never a candidate).
    for (const channel of LISTED) {
      const rows = ctx.db.query("conversations").withIndex("by_channel_last", (q) => direction === "older"
        ? q.eq("channel", channel).lte("lastMessageAt", chat.lastMessageAt) : q.eq("channel", channel).gte("lastMessageAt", chat.lastMessageAt))
        .order(direction === "older" ? "desc" : "asc");
      let seen = 0;
      for await (const other of rows) {
        if (++seen > 200) break;
        if (!await candidate(other)) continue;
        if (!best || (direction === "older" ? other.lastMessageAt > best.lastMessageAt : other.lastMessageAt < best.lastMessageAt)) best = other;
        break;
      }
    }
    if (best) return best._id;
  }
  return null;
}

/** `changed`: this call settled it, so its Undo may take it back; false when it already was (another app, an agent). */
const vSettled = v.object({ settledAt: v.number(), next: v.union(v.id("conversations"), v.null()), changed: v.optional(v.boolean()) });

/**
 * Settle a chat. Settling a settled chat again (a retry, another device) changes nothing and succeeds; a chat with
 * something still open is refused with what. `advance`: also say which chat to open next.
 */
export const settleChat = mutation({
  args: { key: v.string(), id: v.string(), advance: v.optional(v.boolean()), device: v.optional(v.id("petDevices")) },
  returns: vSettled,
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const chat = await listedChat(ctx, args.id);
    if (isSettled(chat)) return { settledAt: chat.settledAt!, next: args.advance ? await nextOpen(ctx, chat) : null, changed: false };
    const why = await holdsOpen(ctx, chat);
    if (why) throw new ArgumentError(why);
    const settledAt = Math.max(Date.now(), chat.lastMessageAt);
    await ctx.db.patch(chat._id, { settledAt, settledBy: await ownerOn(ctx, args.device), settleAtTurnEnd: undefined });
    return { settledAt, next: args.advance ? await nextOpen(ctx, chat) : null, changed: true };
  },
});

/** Bring a settled chat back. `undo`: the Undo of a settle just made, which leaves when it was last unsettled as it was. */
export const unsettleChat = mutation({
  args: { key: v.string(), id: v.string(), undo: v.optional(v.boolean()), device: v.optional(v.id("petDevices")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const chat = await listedChat(ctx, args.id);
    if (!isSettled(chat) && !chat.settleAtTurnEnd) return null;
    await ctx.db.patch(chat._id, { settledAt: undefined, settledBy: undefined, settleAtTurnEnd: undefined, ...(args.undo ? {} : { unsettledAt: Date.now() }) });
    return null;
  },
});

/** Keep a chat from settling by itself after days idle, or let it again (T3's per-thread auto-settle switch). */
export const setAutoSettle = mutation({
  args: { key: v.string(), id: v.string(), enabled: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const chat = await listedChat(ctx, args.id);
    if (args.enabled === (chat.autoSettleOff === undefined)) return null;
    await ctx.db.patch(chat._id, { autoSettleOff: args.enabled ? undefined : Date.now() });
    return null;
  },
});

const vRetention = v.object({
  autoSettleDays: v.union(v.number(), v.null()),
  deleteSettledDays: v.union(v.number(), v.null()),
  lastCleanup: v.union(v.object({ at: v.number(), chats: v.number(), bytes: v.number() }), v.null()),
});

/** Settings → Chats, on the dashboard and the phone. */
export const getRetention = query({
  args: { key: v.string() },
  returns: vRetention,
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    return await retention(ctx);
  },
});

/** Change either number of days; null turns it off. Saving what is already saved changes nothing. */
export const setRetention = mutation({
  args: { key: v.string(), autoSettleDays: v.optional(v.union(v.number(), v.null())), deleteSettledDays: v.optional(v.union(v.number(), v.null())) },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const check = (days: number | null | undefined, range: { min: number; max: number }) => {
      if (days !== null && days !== undefined && (!Number.isInteger(days) || days < range.min || days > range.max)) {
        throw new ArgumentError(`Pick a whole number of days from ${range.min} to ${range.max}.`);
      }
    };
    check(args.autoSettleDays, AUTO_SETTLE_DAYS);
    check(args.deleteSettledDays, DELETE_SETTLED_DAYS);
    const install = await ctx.db.query("installation").first();
    if (!install) throw new ArgumentError("Perry isn't set up yet.");
    await ctx.db.patch(install._id, {
      ...(args.autoSettleDays !== undefined ? { autoSettleDays: args.autoSettleDays } : {}),
      ...(args.deleteSettledDays !== undefined ? { deleteSettledDays: args.deleteSettledDays } : {}),
    });
    return null;
  },
});

/**
 * How many chats the phone's Settled row holds: those listChatsPage gives with `settled: true`, and with `personal`
 * only the owner's own, without a schedule's (the phone's Chats leaves those to the Board). `projectId`: that project's.
 */
export const settledCount = query({
  args: { key: v.string(), personal: v.optional(v.boolean()), projectId: v.optional(v.string()) },
  returns: v.number(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    let count = 0;
    for await (const chat of ctx.db.query("conversations").withIndex("by_settled", (q) => q.gt("settledAt", 0))) {
      if ((args.personal && chat.jobId) || (args.projectId && chat.projectId !== args.projectId)) continue;
      if (isSettled(chat) && (LISTED as readonly string[]).includes(chat.channel) && !await riffChat(ctx, chat._id)) count += 1;
    }
    return count;
  },
});

// --- Agents ---------------------------------------------------------------------------------

/**
 * settle_chat and unsettle_chat (tools.ts). An agent always reaches its own chat; settling it takes effect when the
 * reply it is writing ends well with nothing else waiting (codex.markFinalized calls settleAfterTurn), like T3's
 * "settling this thread applies at turn end". Another chat only from one of the owner's own chats with them (not a
 * job's, a background task's, an agent's or someone else's), and only within its project: what history.ts lets it
 * read, and no further.
 */
export const fromAgent = internalMutation({
  args: { turnId: v.id("codexTurns"), chatId: v.optional(v.string()), action: v.union(v.literal("settle"), v.literal("unsettle")) },
  returns: v.any(),
  handler: async (ctx, args) => {
    const turn = await ctx.db.get(args.turnId);
    const caller = turn ? await ctx.db.get(turn.conversationId) : null;
    if (!turn || !caller || caller.contactId) return { refused: true, error: "Only the owner's chats can settle chats." };
    const id = args.chatId ? ctx.db.normalizeId("conversations", args.chatId) : caller._id;
    const target = id ? await ctx.db.get(id) : null;
    if (!target || !(LISTED as readonly string[]).includes(target.channel)) return { refused: true, error: "No chat with that id. Ids come from search_chats." };
    const own = target._id === caller._id;
    if (!own) {
      const direct = !caller.jobId && !caller.taskId && !caller.providerAgent && !caller.parentConversationId;
      if (!direct || target.contactId || target.projectId !== caller.projectId) {
        return { refused: true, error: "This chat may settle only itself. Settling other chats is for the owner's own chats with you, within the same project." };
      }
    }
    if (args.action === "unsettle") {
      if (isSettled(target) || target.settleAtTurnEnd) await ctx.db.patch(target._id, { settledAt: undefined, settledBy: undefined, settleAtTurnEnd: undefined, unsettledAt: Date.now() });
      return { unsettled: true };
    }
    if (isSettled(target)) return { settled: true, already: true };
    if (own && turn.status === "running") {
      await ctx.db.patch(target._id, { settleAtTurnEnd: { at: Date.now(), chatId: caller._id, name: titleOf(caller) } });
      return { settlesWhenReplyEnds: true, note: "It settles once this reply ends, unless something is still open then. Any new message brings it back." };
    }
    const why = await holdsOpen(ctx, target);
    if (why) return { refused: true, error: why };
    await ctx.db.patch(target._id, { settledAt: Math.max(Date.now(), target.lastMessageAt), settledBy: { by: "agent", chatId: caller._id, name: titleOf(caller) }, settleAtTurnEnd: undefined });
    return { settled: true };
  },
});

/** A turn ended (codex.markFinalized): a settle its agent asked for applies now, if it ended well and nothing waits. */
export async function settleAfterTurn(ctx: MutationCtx, chatId: Id<"conversations">, turn: Doc<"codexTurns">) {
  const chat = await ctx.db.get(chatId);
  if (!chat?.settleAtTurnEnd) return;
  const asked = chat.settleAtTurnEnd;
  const ended = turn.status === "done" && !turn.stopped && !turn.error;
  const why = ended ? await holdsOpen(ctx, chat, turn._id) : "The reply did not finish.";
  await ctx.db.patch(chat._id, {
    settleAtTurnEnd: undefined,
    ...(why ? {} : { settledAt: Math.max(Date.now(), chat.lastMessageAt), settledBy: { by: "agent" as const, ...(asked.chatId ? { chatId: asked.chatId } : {}), ...(asked.name ? { name: asked.name } : {}) } }),
  });
}

// --- Settling idle chats, and deleting old settled ones ---------------------------------------------

/** One batch of chats idle past the owner's days, newest first from `before`; each that may settle does. */
export const autoSettleBatch = internalMutation({
  args: { now: v.number(), before: v.optional(v.number()) },
  returns: v.object({ settled: v.number(), next: v.union(v.number(), v.null()) }),
  handler: async (ctx, args) => {
    const { autoSettleDays } = await retention(ctx);
    if (autoSettleDays === null) return { settled: 0, next: null };
    const cutoff = Math.min(args.now - autoSettleDays * DAY_MS, args.before ?? Infinity);
    const rows = await ctx.db.query("conversations").withIndex("by_channel_last", (q) => q.eq("channel", "web").lt("lastMessageAt", cutoff)).order("desc").take(SETTLE_BATCH);
    let settled = 0;
    for (const chat of rows) {
      if (isSettled(chat) || !automatic(chat) || await holdsOpen(ctx, chat)) continue;
      await ctx.db.patch(chat._id, { settledAt: Math.max(args.now, chat.lastMessageAt), settledBy: { by: "auto" } });
      settled += 1;
    }
    return { settled, next: rows.length === SETTLE_BATCH ? rows[rows.length - 1].lastMessageAt : null };
  },
});

/** Where the walk through by_settled got to: its order is settledAt, then _creationTime, then _id. */
const vCursor = v.object({ settledAt: v.number(), created: v.number(), id: v.string() });
const pastCursor = (chat: Doc<"conversations">, after: { settledAt: number; created: number; id: string }) =>
  chat.settledAt! !== after.settledAt ? chat.settledAt! > after.settledAt
    : chat._creationTime !== after.created ? chat._creationTime > after.created : chat._id > after.id;

/** The next settled chat old enough to delete, oldest first from the cursor; ones that must stay are passed over. */
export const nextToDelete = internalQuery({
  args: { now: v.number(), after: v.optional(vCursor) },
  returns: v.union(v.null(), vCursor),
  handler: async (ctx, args) => {
    const { deleteSettledDays } = await retention(ctx);
    if (!deleteSettledDays) return null;
    const cutoff = args.now - deleteSettledDays * DAY_MS;
    const from = args.after?.settledAt ?? 0;
    for await (const chat of ctx.db.query("conversations").withIndex("by_settled", (q) => q.gte("settledAt", Math.max(from, 1)).lt("settledAt", cutoff))) {
      // Chats settled in the same sweep share a settledAt: the rest of the index order tells them apart.
      if (args.after && !pastCursor(chat, args.after)) continue;
      if (isSettled(chat) && automatic(chat) && !await holdsOpen(ctx, chat)) return { settledAt: chat.settledAt!, created: chat._creationTime, id: chat._id };
    }
    return null;
  },
});

/**
 * Delete one settled chat for good, checked again first: a message that arrived since, a pin, or anything open keeps
 * it. Returns what it freed, and the files on disk to delete now that it has committed.
 */
export const deleteSettled = internalMutation({
  args: { id: v.id("conversations"), now: v.number() },
  returns: v.union(v.null(), v.object({ bytes: v.number(), paths: v.array(v.string()) })),
  handler: async (ctx, args) => {
    const chat = await ctx.db.get(args.id);
    const { deleteSettledDays } = await retention(ctx);
    if (!chat || !deleteSettledDays || !isSettled(chat) || !automatic(chat) || chat.settledAt! >= args.now - deleteSettledDays * DAY_MS) return null;
    if (await holdsOpen(ctx, chat)) return null;
    return await purgeChat(ctx, chat, "free");
  },
});

/**
 * Every hour: settle chats idle past the owner's days, then delete settled chats kept past theirs, one at a time
 * with a pause between, at most DELETES_PER_SWEEP before the rest wait a minute. `now` stands in for the clock (the
 * end-to-end check's way to be weeks ahead); it carries over to a continuation.
 */
export const sweep = internalAction({
  args: { now: v.optional(v.number()) },
  returns: v.object({ settled: v.number(), deleted: v.number(), bytes: v.number() }),
  handler: async (ctx, args): Promise<{ settled: number; deleted: number; bytes: number }> => {
    const now = args.now ?? Date.now();
    let settled = 0;
    for (let before: number | undefined; ;) {
      const batch: { settled: number; next: number | null } = await ctx.runMutation(internal.settle.autoSettleBatch, { now, ...(before !== undefined ? { before } : {}) });
      settled += batch.settled;
      if (batch.next === null) break;
      before = batch.next;
    }
    let deleted = 0, bytes = 0;
    let after: { settledAt: number; created: number; id: string } | undefined;
    while (deleted < DELETES_PER_SWEEP) {
      const next: { settledAt: number; created: number; id: string } | null = await ctx.runQuery(internal.settle.nextToDelete, { now, ...(after ? { after } : {}) });
      if (!next) break;
      after = next;
      const freed: { bytes: number; paths: string[] } | null = await ctx.runMutation(internal.settle.deleteSettled, { id: next.id as Id<"conversations">, now });
      if (!freed) continue;
      for (const path of freed.paths) {
        // Only ever inside Perry's own uploads and files folders, and counted only once it is really gone; one
        // already gone or held open elsewhere is let be.
        if (!ours(path)) continue;
        try {
          const { size } = statSync(/*turbopackIgnore: true*/ path);
          rmSync(/*turbopackIgnore: true*/ path);
          bytes += size;
        } catch { /* left for the Library's own sync to notice, and not counted as freed */ }
      }
      deleted += 1;
      bytes += freed.bytes;
      await new Promise((resolve) => setTimeout(resolve, DELETE_PAUSE_MS));
    }
    if (deleted) {
      await ctx.runMutation(internal.settle.recordCleanup, { chats: deleted, bytes });
      console.log(`[perry] deleted ${deleted} settled ${deleted === 1 ? "chat" : "chats"}, freed ${(bytes / 1024 / 1024).toFixed(1)} MB`);
    }
    if (deleted === DELETES_PER_SWEEP) await ctx.scheduler.runAfter(60_000, internal.settle.sweep, args.now !== undefined ? { now: args.now } : {});
    return { settled, deleted, bytes };
  },
});

export const recordCleanup = internalMutation({
  args: { chats: v.number(), bytes: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const install = await ctx.db.query("installation").first();
    if (install) await ctx.db.patch(install._id, { settledCleanup: { at: Date.now(), chats: args.chats, bytes: args.bytes } });
    return null;
  },
});

/**
 * Everything a chat owns, gone with it: its runs and their steps, turns and their streams and steers, attachments,
 * answers, sends, questions, computer requests, terminals, handoffs, phone batches, workspace membership, its name
 * request and its messages. What Perry saved to memory, notes, approvals (the record of what was allowed) and the
 * task a background chat worked on stay. "library" keeps its files in the Library, as deleting a chat by hand
 * always has; "free" deletes the files only it had that are Perry's to delete (library.chatPurged). Returns the
 * bytes freed (its files and message text) and the files on disk the caller deletes once this commits.
 */
export async function purgeChat(ctx: MutationCtx, chat: Doc<"conversations">, files: "library" | "free"): Promise<{ bytes: number; paths: string[] }> {
  const id = chat._id;
  const task = chat.taskId ? await ctx.db.get(chat.taskId) : null;
  if (task && ["queued", "running", "blocked"].includes(task.status)) {
    await ctx.db.patch(task._id, { status: "cancelled", question: undefined, waiting: undefined, updatedAt: Date.now() });
  }
  for (const run of await ctx.db.query("runs").withIndex("by_conversation", (q) => q.eq("conversationId", id)).collect()) {
    for (const span of await ctx.db.query("runSpans").withIndex("by_run", (q) => q.eq("runId", run._id)).collect()) await ctx.db.delete(span._id);
    await ctx.db.delete(run._id);
  }
  const attachments = await ctx.db.query("chatAttachments").withIndex("by_conversation", (q) => q.eq("conversationId", id)).collect();
  // Its files stay in the Library, with another chat that has them or none; or, freeing space, go when only it had them.
  const freed = files === "free" ? await chatPurged(ctx, id) : (await chatDeleted(ctx, id), { paths: [] as string[], bytes: 0 });
  let bytes = freed.bytes;
  const paths = new Set(freed.paths);
  for (const attachment of attachments) {
    // A stored file goes with the chat, unless a branch of it still shows it.
    if (attachment.storageId && !await storedElsewhere(ctx, attachment.storageId, id)) {
      await ctx.storage.delete(attachment.storageId);
      bytes += attachment.size;
    }
    if (files === "free" && attachment.localPath && ours(attachment.localPath) && !paths.has(attachment.localPath)
      && !(await ctx.db.query("chatAttachments").withIndex("by_path", (q) => q.eq("localPath", attachment.localPath)).collect()).some((row) => row.conversationId !== id)
      && !await ctx.db.query("library").withIndex("by_path", (q) => q.eq("localPath", attachment.localPath)).first()) {
      paths.add(attachment.localPath);
    }
    await ctx.db.delete(attachment._id);
  }
  // Steers by chat as well as by turn: one whose turn is already gone would be left behind otherwise.
  for (const steer of await ctx.db.query("codexSteers").withIndex("by_conversation_status", (q) => q.eq("conversationId", id)).collect()) await ctx.db.delete(steer._id);
  await ctx.runMutation(internal.codex.pruneOrphans, { conversationId: id });
  await cancelTitle(ctx, id);
  for (const row of await ctx.db.query("interactiveAnswers").withIndex("by_conversation", (q) => q.eq("conversationId", id)).collect()) await ctx.db.delete(row._id);
  for (const row of await ctx.db.query("interactiveSources").withIndex("by_conversation", (q) => q.eq("conversationId", id)).collect()) await ctx.db.delete(row._id);
  for (const row of await ctx.db.query("chatSends").withIndex("by_request", (q) => q.eq("conversationId", id)).collect()) await ctx.db.delete(row._id);
  for (const row of await ctx.db.query("userQuestions").withIndex("by_chat", (q) => q.eq("conversationId", id)).collect()) await ctx.db.delete(row._id);
  for (const request of await ctx.db.query("machineRequests").withIndex("by_chat", (q) => q.eq("conversationId", id)).collect()) {
    if (request.projectId && (await ctx.db.get(request.projectId))?.workspaceRequestId === request._id) await ctx.db.patch(request.projectId, { workspaceRequestId: undefined });
    await ctx.db.delete(request._id);
  }
  for (const row of await ctx.db.query("terminalSessions").withIndex("by_chat", (q) => q.eq("conversationId", id)).collect()) await ctx.db.delete(row._id);
  // A child's report still on its way here is not lost with the chat: handOff sends it to the main chat (tasks.ts),
  // and so does a worker's this chat never answered (workers.reroute).
  await reroute(ctx, id);
  for (const row of await ctx.db.query("taskHandoffs").withIndex("by_conversation_state", (q) => q.eq("conversationId", id)).collect()) {
    if (row.state !== "pending" && row.state !== "waiting") { await ctx.db.delete(row._id); continue; }
    await ctx.db.patch(row._id, { state: "pending", runId: undefined, tries: 0 });
    await ctx.scheduler.runAfter(250, internal.tasks.handOff, { id: row._id });
  }
  for (const row of await ctx.db.query("phoneInbox").withIndex("by_conversation", (q) => q.eq("conversationId", id)).collect()) {
    if (row.scheduledId) await ctx.scheduler.cancel(row.scheduledId);
    await ctx.db.delete(row._id);
  }
  for (const row of await ctx.db.query("workspaceFiles").withIndex("by_conversation", (q) => q.eq("conversationId", id)).collect()) await ctx.db.delete(row._id);
  // Its messages, counted for what was freed before they go.
  const thread = ctx.db.normalizeId("agentThreads", chat.threadId);
  if (thread) for (const message of await ctx.db.query("agentMessages").withIndex("by_thread_order", (q) => q.eq("threadId", thread)).collect()) bytes += message.text.length + message.message.content.length;
  await ctx.db.delete(id);
  await deleteThread(ctx, chat.threadId);
  return { bytes, paths: [...paths] };
}
