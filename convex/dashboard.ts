import { briefTime, summary } from "./rhythm";
import { modelPicked } from "./writing";
import { createHash } from "node:crypto";
import { avatarView, type AvatarView } from "./avatars";
import { streaming } from "./lib/turn-stream";
import { turnErrorCode, type TurnFailure, type TurnErrorCode } from "../lib/turn-errors";
import { hide, savedValues } from "./vault";
import { createThread, deleteMessages, deleteThread, listMessages, saveMessages, searchMessages } from "./lib/agent";
import { v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { assertDashboardKey } from "./lib/auth";
import { NOTICE_CLASSES, noticeOn, vNotices, type NoticeClass } from "./lib/notices";
import { problemWith, resolve as resolveShortcuts, SHORTCUT_IDS, SHORTCUTS, type ShortcutId, type Shortcuts } from "./lib/shortcuts";
import { ABSOLUTE_PATH, stepsKey } from "./media";
import { chatDeleted, index as indexInLibrary, storedElsewhere } from "./library";
import { defaultAccess, defaultEngine, engineFor, guestEngine, type Onboarding } from "./installation";
import { callName, DEFAULT_NAME, readPersona, type Persona, type PersonaVersion } from "./persona";
import { PAUSED_ERROR, type Access } from "./lib/commands";
import { assertRunning } from "./pause";
import { ENGINE_LABELS, ENGINES, type EngineKind } from "./lib/engines";
import type { CatalogApp, ConnectedAccount, TokenAuthOption } from "./composio";
import { policyOf, type Policy } from "./runner";
import { turnHealth } from "./lib/turn-health";
import { vAccess, vEngine, vMemoryKind, vPolicy } from "./schema";
import { engineLockable, pickPatch } from "./engines";
import { liveRunners } from "./usage";
import { chatRunner, engineModels } from "./models";
import { ArgumentError } from "../server/validate";
import { APPROVAL_TTL_MS, accessChanged } from "./approvals";
import { QUIET } from "./jobs";
import type { VaultEntry } from "./vault";
import { OUTBOX_TTL_MS } from "./conversations";
import { liveSpeech, VOICE_PREVIEW } from "./screen";
import { assertQueueRoom, byQueuePosition, MAX_QUEUED_PER_CHAT, queuePosition, steerable } from "./queue";
import { beingNamed, cancelTitle, requestTitle } from "./titles";
import { watchProblem } from "./work";
import { describeStep, spansOfCalls, STARTING, summarize, WAITING, WRITING, type Step } from "./lib/activity";
import { STOPPED } from "./codex";
import { pictureOf, stepCard, type StepCard } from "./lib/steps";
import { diagnostics } from "./lib/internet";
import { choiceForChat } from "./routing";
import { questionAnswerText } from "../lib/interactive";
import { updateIn } from "./lib/plain";
import { citedMemories } from "../lib/reply-text";
import { recheckInternetConnections } from "./composio";
import { findBrowser } from "./lib/browser";
import { turnForRun } from "./lib/run-turn";
import { pausedAt } from "./pause";
import { chooseComputer } from "./computers";
import { petRunning } from "./lib/petLiveness";
import { isVoiceNote, VOICE_HEARD } from "../lib/voice-note";
import { deletesAt, isSettled, purgeChat, retention } from "./settle";

/**
 * Everything the web dashboard is allowed to do.
 *
 * These are the only public functions in the deployment. Each one checks the
 * dashboard key first and does nothing before it passes, so there is exactly
 * one line to audit per entry point.
 */

/** Web sessions have their own Agent threads and share the same memory pool. */
const WEB_CHANNEL = "web" as const;

const vKey = v.string();

// --- Web chat ------------------------------------------------------------

export type ChatMessage = {
  id: string;
  attachmentKey?: string;
  runId?: Id<"runs">;
  failure?: TurnFailure;
  role: string;
  text: string;
  /** An update to a running task, shown as the owner's words: its task carries on from it, so the chat never goes back to it. */
  taskUpdate?: true;
  createdAt: number;
  /** Its files; one deleted from the Library is `removed`, with no address. */
  attachments: Array<{ id?: Id<"chatAttachments">; url: string; fileName: string; contentType: string; screenshot?: Doc<"chatAttachments">["screenshot"]; removed?: true }>;
  /** Sent, and not yet in the history: the history only gets it with its reply. */
  pending?: boolean;
  delivery?: MessageDelivery;
  queued?: QueuedTurn;
  /** The active reply this message is being prepared for, awaiting, or has joined. */
  steer?: { runId: Id<"runs">; status: "preparing" | "pending" | "applied" | "late" };
  /** The memories a reply said it relied on (codex.finishTurn). */
  memories?: Array<{ id: string; text: string }>;
  reactions?: { owner?: string; perry?: string };
};

/** A delivery projection, not a provider read receipt. Saved history needs no transient label. */
export type MessageDelivery = {
  stage: "uploading" | "sending" | "preparing" | "transcribing" | "queued" | "starting" | "waiting" | "sent" | "held" | "stopped" | "failed";
  engine?: EngineKind;
  following?: true;
  upload?: { index: number; total: number };
};

/**
 * A message sent and waiting its turn in the chat's queue (queue.ts). `now`: it is not waiting behind anything,
 * so it stays with the conversation rather than under Up next: it is being prepared to join the reply running,
 * or with nothing running it is the first to start. `action`: what sending it early does:
 * "steer" joins the reply running; "send" moves it to the front, to start next. `retry`: another engine's try
 * at an earlier message, which keeps its words. `held`: it waits for its engine's limit to reset (routing.ts).
 */
export type QueuedTurn = {
  id: Id<"codexTurns">; conversationId: Id<"conversations">; position: number; action: "steer" | "send";
  preparing?: true; now?: true; retry?: true; held?: true;
};

/** Where a saved reply keeps the memories it relied on. */
const MEMORIES_MARKER = /\n?<!-- memories: ([^>]+) -->/;

const ATTACHMENTS_MARKER = /\n?<!-- attachments:([^>]+) -->\s*$/;
/** sendChat's Perry Live preview note, for the engine only. */
const VOICE_PREVIEW_MARKER = /\n*<!-- Perry Live preview:[^>]*-->/;

function webChat(conversation: Doc<"conversations"> | null) {
  if (!conversation || conversation.channel !== WEB_CHANNEL) {
    throw new Error("Chat not found.");
  }
  return conversation;
}

/**
 * Any of the owner's chats: a web chat, or their Telegram or WhatsApp chat,
 * which the web app shows and writes in too. Deleting, branching and
 * rewinding stay web-only (webChat): a messaging app's messages are already
 * on the phone and cannot be taken back.
 */
function ownerChat(conversation: Doc<"conversations"> | null) {
  if (!conversation) throw new Error("Chat not found.");
  return conversation;
}

/** The channels the chat list shows. */
const LISTED = ["web", "telegram", "whatsapp"] as const;
const APP_NAME = { web: "Untitled chat", telegram: "Telegram", whatsapp: "WhatsApp" } as const;
export const titleOf = (chat: Doc<"conversations">) => chat.title ?? APP_NAME[chat.channel];

/**
 * Whether a reply is on its way. A web chat counts what it sent (pendingTurns);
 * a messaging app's chat also runs turns sent from the phone, so its queued or
 * running turn says.
 */
async function isBusy(ctx: QueryCtx, chat: Doc<"conversations">): Promise<boolean> {
  if ((chat.pendingTurns ?? 0) > 0) return true;
  if (chat.channel === WEB_CHANNEL) return false;
  for (const status of ["running", "queued"] as const) {
    const turn = await ctx.db.query("codexTurns")
      .withIndex("by_conversation_status", (q) => q.eq("conversationId", chat._id).eq("status", status))
      .first();
    if (turn && turn.kind !== "compact" && !turn.flush && !turn.checkpoint) return true;
  }
  return false;
}

/** When the chat's current turn started, or, while it is still queued, when it was sent; for "Working 2m" in the list. */
async function busySince(ctx: QueryCtx, chat: Doc<"conversations">): Promise<number | undefined> {
  const running = await ctx.db.query("codexTurns")
    .withIndex("by_conversation_status", (q) => q.eq("conversationId", chat._id).eq("status", "running"))
    .first();
  if (running) return running.startedAt ?? running.createdAt;
  const queued = await ctx.db.query("codexTurns")
    .withIndex("by_conversation_status", (q) => q.eq("conversationId", chat._id).eq("status", "queued"))
    .first();
  return queued?.createdAt;
}

/** What a chat is doing, for the label beside it: waiting on the owner comes first. */
export type ChatStatus = "needs-approval" | "running" | "error" | "idle";

export type ChatSummary = {
  id: Id<"conversations">;
  /** Where the chat happens: the web app, or the owner's Telegram or WhatsApp. */
  channel: "web" | "telegram" | "whatsapp";
  title: string;
  lastMessageAt: number;
  parentConversationId?: Id<"conversations">;
  branchedFromMessageId?: string;
  status: ChatStatus;
  /** While it is working: when the current turn started (busySince), for the elapsed time beside "Working". */
  workingSince?: number;
  replyCompleted?: boolean;
  pinned: boolean;
  /** Set on the chat where a scheduled job's results collect. */
  jobId?: Id<"jobs">;
  systemJob?: boolean;
  taskId?: Id<"tasks">;
  isAgent?: boolean;
  engine?: EngineKind;
  agent?: { status: Doc<"tasks">["status"]; startedAt: number; finishedAt?: number; execution?: ChatAgent["execution"] };
  /** A reply came after the owner last had the chat open. */
  unseen: boolean;
  /** A runner is naming it; its title is the first message until then (titles.ts). */
  naming: boolean;
  /** The project it is in, whose folder the sidebar shows it in (projects.ts). */
  projectId?: Id<"projects">;
  /** Perry's chat with someone else (contacts.ts), which the owner only reads; `group` when it is a group's. */
  contact?: { group: boolean };
  /** Settled (settle.ts): when, and by whom; the lists fold it under Settled. */
  settledAt?: number;
  settledBy?: "owner" | "agent" | "auto";
  /** When a settled chat is deleted for good, when the owner has Perry delete them (Settings → Chats). */
  deletesAt?: number;
  /** Kept from settling by itself after days idle. */
  autoSettleOff?: boolean;
  /** Its agent settled it; it settles when the reply ends. */
  settling?: boolean;
};

/** A reply after the owner last looked. A job's quiet NOTHING is not one; a chat never opened only counts for jobs. */
function isUnseen(chat: Doc<"conversations">, job: Doc<"jobs"> | undefined | null): boolean {
  if ((chat.pendingTurns ?? 0) > 0) return false;
  if (chat.jobId) return Boolean(job?.lastResult && job.lastResult.trim() !== QUIET) && chat.lastMessageAt > (chat.seenAt ?? 0);
  return chat.seenAt !== undefined && chat.lastMessageAt > chat.seenAt;
}

/** Every chat the list shows, in no particular order. */
async function listedChats(ctx: QueryCtx): Promise<Doc<"conversations">[]> {
  const chats = (await Promise.all(LISTED.map((channel) => ctx.db.query("conversations")
    .withIndex("by_channel_last", (q) => q.eq("channel", channel))
    .order("desc")
    .collect()))).flat();
  const riff = await riffChats(ctx);
  return chats.filter((chat) => !riff.has(chat._id));
}

/** A Riff document's editing chat belongs to its document (Riff), not to the list of chats. */
async function riffChats(ctx: QueryCtx): Promise<Set<Id<"conversations">>> {
  const chats = new Set<Id<"conversations">>();
  // Linked chats sort ahead of notes without one in this descending index.
  for await (const note of ctx.db.query("notes").withIndex("by_live_chat").order("desc")) {
    if (note.liveChatId === undefined) break;
    chats.add(note.liveChatId);
  }
  return chats;
}

/**
 * The listed chats that come after `after` in list order (pinned first, then newest first), at most `limit`,
 * reading about as many rows as it gives: the pinned few, then a merge of each channel's newest-first index that
 * stops once the page is full. listChats' order, without collecting every chat. `wanted` narrows it (settled or not).
 */
async function listedPage(ctx: QueryCtx, after: ChatPlace | undefined, limit: number, wanted: (chat: Doc<"conversations">) => boolean = () => true, newest = false, projectId?: Id<"projects">): Promise<Doc<"conversations">[]> {
  const riff = await riffChats(ctx);
  const listed = (chat: Doc<"conversations">) => (LISTED as readonly string[]).includes(chat.channel) && !riff.has(chat._id) && wanted(chat);
  // `newest`: by last activity alone, pinned chats among the rest (the first page only).
  const place = newest ? (chat: Doc<"conversations">): ChatPlace => [0, chat.lastMessageAt, chat._id] : placeOf;
  const later = (chat: Doc<"conversations">) => !after || byPlace(place(chat), after) > 0;
  // One project's are few: all of them, rather than every chat there is.
  if (projectId) {
    return (await ctx.db.query("conversations").withIndex("by_project", (q) => q.eq("projectId", projectId)).collect())
      .filter((chat) => listed(chat) && later(chat)).sort((a, b) => byPlace(place(a), place(b))).slice(0, limit);
  }
  const page: Doc<"conversations">[] = [];
  if (!newest && (!after || after[0] > 0)) {
    const pinned = (await ctx.db.query("conversations").withIndex("by_pinned", (q) => q.gt("pinnedAt", 0)).order("desc").collect())
      .filter((chat) => listed(chat) && later(chat)).sort((a, b) => byPlace(placeOf(a), placeOf(b)));
    page.push(...pinned.slice(0, limit));
    if (page.length >= limit) return page;
  }
  // Past the pinned ones the cursor's lastMessageAt bounds each index; equal times are put in list order below.
  const from = after && after[0] === 0 ? after[1] : undefined;
  const sources = LISTED.map((channel) => runsOf(ctx.db.query("conversations")
    .withIndex("by_channel_last", (q) => from === undefined ? q.eq("channel", channel) : q.eq("channel", channel).lte("lastMessageAt", from))
    .order("desc")[Symbol.asyncIterator](), (chat) => (newest || chat.pinnedAt === undefined) && listed(chat) && later(chat), place));
  try {
    const heads = await Promise.all(sources.map((source) => source.next()));
    while (page.length < limit) {
      let best = -1;
      for (const [index, head] of heads.entries()) {
        if (!head.done && (best < 0 || byPlace(place(head.value), place(heads[best].value as Doc<"conversations">)) < 0)) best = index;
      }
      if (best < 0) break;
      page.push(heads[best].value as Doc<"conversations">);
      heads[best] = await sources[best].next();
    }
  } finally {
    // An unfinished statement holds a read snapshot open (server/db.ts, first()).
    for (const source of sources) await source.return(undefined);
  }
  return page;
}

/** One channel's chats newest first, those with the same lastMessageAt put in list order (the index has them by id descending). */
async function* runsOf(rows: AsyncIterator<Doc<"conversations">>, keep: (chat: Doc<"conversations">) => boolean, place = placeOf): AsyncGenerator<Doc<"conversations">, void, undefined> {
  let run: Doc<"conversations">[] = [];
  try {
    for (;;) {
      const step = await rows.next();
      if (step.done || (run.length && step.value.lastMessageAt !== run[0].lastMessageAt)) {
        yield* run.sort((a, b) => byPlace(place(a), place(b)));
        run = [];
      }
      if (step.done) return;
      if (keep(step.value)) run.push(step.value);
    }
  } finally { await rows.return?.(); }
}

/** What the list says about each of these chats, in the order given. */
async function chatSummaries(ctx: QueryCtx, listed: Doc<"conversations">[]): Promise<ChatSummary[]> {
  const asking = new Set((await ctx.db.query("approvals")
    .withIndex("by_status", (q) => q.eq("status", "pending").gt("createdAt", Date.now() - APPROVAL_TTL_MS))
    .collect()).map((row) => row.conversationId));
  // Only the jobs and tasks these chats name, by id: a page of the list reads a page's worth.
  const jobs = new Map<Id<"jobs">, Doc<"jobs">>();
  const tasks = new Map<Id<"tasks">, Doc<"tasks">>();
  for (const id of new Set(listed.flatMap((chat) => chat.jobId ? [chat.jobId] : []))) { const job = await ctx.db.get(id); if (job) jobs.set(id, job); }
  for (const id of new Set(listed.flatMap((chat) => chat.taskId ? [chat.taskId] : []))) { const task = await ctx.db.get(id); if (task) tasks.set(id, task); }
  const naming = await beingNamed(ctx);
  const groups = new Set<Id<"contacts">>();
  for (const id of new Set(listed.flatMap((chat) => chat.contactId ? [chat.contactId] : []))) if ((await ctx.db.get(id))?.kind === "group") groups.add(id);
  const { deleteSettledDays } = await retention(ctx);
  return await Promise.all(listed.map(async (chat): Promise<ChatSummary> => {
    const running = await isBusy(ctx, chat);
    const latestRun = running || asking.has(chat._id) ? null : await ctx.db.query("runs")
      .withIndex("by_conversation", (q) => q.eq("conversationId", chat._id))
      .order("desc")
      .first();
    const since = chat.providerAgent ? (chat.providerAgent.status === "running" ? chat.providerAgent.startedAt : undefined)
      : running && !asking.has(chat._id) ? await busySince(ctx, chat) : undefined;
    return {
      id: chat._id,
      channel: chat.channel,
      title: titleOf(chat),
      lastMessageAt: chat.lastMessageAt,
      parentConversationId: chat.parentConversationId ?? (chat.taskId ? tasks.get(chat.taskId)?.origin : undefined),
      branchedFromMessageId: chat.branchedFromMessageId,
      status: chat.providerAgent ? (chat.providerAgent.status === "running" ? "running" : chat.providerAgent.status === "failed" ? "error" : "idle") : asking.has(chat._id) ? "needs-approval" : running ? "running" : latestRun?.status === "error" && latestRun.error !== STOPPED ? "error" : "idle",
      ...(since !== undefined ? { workingSince: since } : {}),
      replyCompleted: chat.providerAgent ? chat.providerAgent.status === "done" : latestRun?.status === "ok",
      pinned: chat.pinnedAt !== undefined,
      jobId: chat.jobId,
      systemJob: Boolean(chat.jobId && jobs.get(chat.jobId)?.builtin),
      taskId: chat.taskId,
      isAgent: Boolean(chat.taskId || chat.providerAgent),
      engine: (chat.taskId ? shownEngine(tasks.get(chat.taskId)) : undefined) ?? chat.engine,
      ...(chat.providerAgent ? { agent: { status: chat.providerAgent.status, startedAt: chat.providerAgent.startedAt, finishedAt: chat.providerAgent.finishedAt } }
        : chat.taskId && tasks.has(chat.taskId) ? { agent: { status: tasks.get(chat.taskId)!.status, startedAt: tasks.get(chat.taskId)!.createdAt,
          execution: await taskExecution(ctx, tasks.get(chat.taskId)!),
          ...(["done", "failed", "cancelled"].includes(tasks.get(chat.taskId)!.status) ? { finishedAt: tasks.get(chat.taskId)!.updatedAt } : {}) } } : {}),
      unseen: isUnseen(chat, chat.jobId ? jobs.get(chat.jobId) : undefined),
      naming: naming.has(chat._id),
      ...(chat.projectId ? { projectId: chat.projectId } : {}),
      ...(chat.contactId ? { contact: { group: groups.has(chat.contactId) } } : {}),
      // A chat working or asking is open whatever settledAt says.
      ...(isSettled(chat) && !running && !asking.has(chat._id) ? { settledAt: chat.settledAt, settledBy: chat.settledBy?.by, ...(deletesAt(chat, deleteSettledDays) ? { deletesAt: deletesAt(chat, deleteSettledDays) } : {}) } : {}),
      ...(chat.autoSettleOff !== undefined ? { autoSettleOff: true } : {}),
      ...(chat.settleAtTurnEnd ? { settling: true } : {}),
    };
  }));
}

/** Where a chat stands in the list: pinned first, most recently pinned on top, then newest first. */
type ChatPlace = [pinnedAt: number, lastMessageAt: number, id: string];
const placeOf = (chat: Doc<"conversations">): ChatPlace => [chat.pinnedAt ?? 0, chat.lastMessageAt, chat._id];
const byPlace = (a: ChatPlace, b: ChatPlace) => b[0] - a[0] || b[1] - a[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0);

export const listChats = query({
  args: { key: vKey },
  handler: async (ctx, args): Promise<ChatSummary[]> => {
    assertDashboardKey(args.key);
    return await chatSummaries(ctx, (await listedChats(ctx)).sort((a, b) => byPlace(placeOf(a), placeOf(b))));
  },
});

/**
 * listChats a page at a time, for the apps, with `search` narrowing it to chats whose title or messages hold
 * those words. The cursor is the place of the last chat given, not a count, so a chat that moves to the top
 * between two pages is neither given twice nor pushes another off the next one.
 */
export const listChatsPage = query({
  /**
   * `settled`: only the settled chats (true), or only the rest (false); unset, all of them, as apps from before settling read it.
   * `personal`: only the owner's own chats, without a schedule's, counted before the page is cut (the pet's chat menu).
   * `newest`: the most recently active, pinned or not, rather than pinned first: what to look in for new replies
   * (the pet, the desktop tray). The first page only.
   * `preview`: each chat's last message, trimmed (previewOf), for a list that shows it under the title (the phone).
   * `projectId`: only that project's chats. Null is every chat, as unset: the phone sends it to learn whether this
   * Perry can narrow the list before it offers to. One deleted meanwhile has none.
   */
  args: { key: vKey, cursor: v.union(v.string(), v.null()), numItems: v.number(), search: v.optional(v.string()), settled: v.optional(v.boolean()), personal: v.optional(v.boolean()), newest: v.optional(v.boolean()), preview: v.optional(v.boolean()), projectId: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args): Promise<{ page: Array<ChatSummary & { snippet?: string; preview?: string }>; isDone: boolean; continueCursor: string }> => {
    assertDashboardKey(args.key);
    if (!Number.isInteger(args.numItems) || args.numItems < 1 || args.numItems > 100) throw new ArgumentError("Ask for 1 to 100 chats at a time.");
    if (args.newest && (args.cursor || args.search)) throw new ArgumentError("The newest chats come as one page, without search.");
    const projectId = args.projectId ? ctx.db.normalizeId("projects", args.projectId) : undefined;
    if (projectId === null) return { page: [], isDone: true, continueCursor: "" };
    let after: ChatPlace | undefined;
    if (args.cursor) {
      const [pinnedAt, lastMessageAt, id] = args.cursor.split(":");
      after = [Number(pinnedAt), Number(lastMessageAt), id ?? ""];
      if (!id || !Number.isFinite(after[0]) || !Number.isFinite(after[1])) throw new ArgumentError("This list moved on. Load it again from the start.");
    }
    const withPreviews = async <T extends ChatSummary>(page: T[], shown: Doc<"conversations">[]) => !args.preview ? page
      : await Promise.all(page.map(async (chat, index) => { const preview = await previewOf(ctx, shown[index]!, chat.status === "running"); return preview ? { ...chat, preview } : chat; }));
    const wanted = (chat: Doc<"conversations">) => (args.settled === undefined || isSettled(chat) === args.settled) && (!args.personal || !chat.jobId) && (!projectId || chat.projectId === projectId);
    const search = args.search?.trim().slice(0, 200) ?? "";
    if (!search) {
      // One more than asked says whether another page follows.
      const found = await listedPage(ctx, after, args.numItems + 1, wanted, args.newest === true, projectId);
      const shown = found.slice(0, args.numItems);
      return { page: await withPreviews(await chatSummaries(ctx, shown), shown), isDone: found.length <= args.numItems, continueCursor: shown.length ? placeOf(shown[shown.length - 1]).join(":") : args.cursor ?? "" };
    }
    // Search looks through every chat's title and messages, so it starts from all of them.
    const { chats, snippets } = await matching((query) => ctx.runQuery(internal.agentStore.searchThreads, query),
      (await listedChats(ctx)).filter(wanted).sort((a, b) => byPlace(placeOf(a), placeOf(b))), search);
    const rest = after ? chats.filter((chat) => byPlace(placeOf(chat), after) > 0) : chats;
    const shown = rest.slice(0, args.numItems);
    const page = await withPreviews((await chatSummaries(ctx, shown)).map((chat) => snippets.has(chat.id) ? { ...chat, snippet: snippets.get(chat.id) } : chat), shown);
    return { page, isDone: shown.length === rest.length, continueCursor: shown.length ? placeOf(shown[shown.length - 1]).join(":") : args.cursor ?? "" };
  },
});

/** How many of a chat's newest saved records a preview looks through for one with words. */
const PREVIEW_SCAN = 100;

/**
 * A chat's newest message in a line: its words, markdown marks and code blocks left out, cut at about 120 characters.
 * One read of the newest saved records by the thread's index, up to PREVIEW_SCAN, until one has words (a tool or
 * system message is passed over); while
 * the chat works, what was just sent and is not saved yet (its outbox, its queued or running turns and the follow-ups
 * that joined them, as getChatMessages shows them) is newer, and stands. A task chat's brief is passed over. An
 * agent's chat is its reply, which Perry keeps on the chat (`providerAgent.text`), as getChatMessages shows it.
 */
async function previewOf(ctx: QueryCtx, chat: Doc<"conversations">, busy: boolean): Promise<string | undefined> {
  const line = (text: string) => {
    const words = text.replace(/```[\s\S]*?(```|$)/g, " ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      // A heading's or a quote's mark at a line's start, emphasis and code marks, and underscores only at a word's
      // edge, so src/my_file.ts keeps its own.
      .replace(/^[ \t]*(#{1,6}|>+)[ \t]*/gm, "").replace(/[*`~|]+/g, "").replace(/(^|[^\p{L}\p{N}_])_+|_+(?![\p{L}\p{N}])/gu, "$1")
      .replace(/\s+/g, " ").trim();
    return words.length > 120 ? `${words.slice(0, 119).trimEnd()}…` : words;
  };
  // The words alone, as getChatMessages shows them: no attachments or cited-memories marker, a question's answer as its words.
  const words = (text: string) => line(shownText(chat, text.replace(ATTACHMENTS_MARKER, "").replace(MEMORIES_MARKER, "").replace(VOICE_PREVIEW_MARKER, "").trimEnd()));
  if (chat.providerAgent) return chat.providerAgent.text ? words(chat.providerAgent.text) || undefined : undefined;
  const sent = (chat.outbox ?? []).filter((item) => item.at > Date.now() - OUTBOX_TTL_MS).map((item) => ({ text: item.text, at: item.at }));
  if (busy) {
    const turns: Doc<"codexTurns">[] = [];
    for (const status of ["running", "queued"] as const) turns.push(...await ctx.db.query("codexTurns").withIndex("by_conversation_status", (q) => q.eq("conversationId", chat._id).eq("status", status)).collect());
    for (const turn of turns) if (turn.savedAt === undefined && turn.kind !== "compact" && !turn.flush && !turn.checkpoint && !turn.hidden) sent.push({ text: turn.prompt, at: turn.createdAt });
    for (const steer of await steersOf(ctx, turns)) if (!steer.hidden) sent.push({ text: steer.prompt, at: steer.createdAt });
  }
  const threadId = ctx.db.normalizeId("agentThreads", chat.threadId);
  // Newest first up to the first message the chat shows: tool records after the last reply are passed over, not
  // counted against it. Bounded, so a run of a hundred tool calls with no words after them reads no further.
  const recent: Doc<"agentMessages">[] = [];
  let saved: Doc<"agentMessages"> | undefined;
  if (threadId) for await (const message of ctx.db.query("agentMessages").withIndex("by_thread_order", (q) => q.eq("threadId", threadId)).order("desc")) {
    recent.push(message);
    if ((message.message.role === "user" || message.message.role === "assistant") && !taskBrief(chat, message.message.role, shownText(chat, message.text ?? "")) && words(message.text)) { saved = message; break; }
    if (recent.length >= PREVIEW_SCAN) break;
  }
  // What is not saved yet is newest, as getChatMessages shows it after the history, whatever its time says. One whose
  // saved copy is already here (an outbox entry left behind) is passed over, as getChatMessages drops it.
  const copied = (item: { text: string; at: number }) => recent.some((message) => message.message.role === "user"
    && message._creationTime >= item.at && words(message.text) === words(item.text));
  const newest = sent.filter((item) => words(item.text) && !copied(item)).sort((a, b) => b.at - a.at)[0];
  if (newest) return words(newest.text);
  return saved ? words(saved.text) : undefined;
}

/** A message's words as its chat shows them: an owner's update to a task without the brief sent along with it. */
const shownText = (chat: Doc<"conversations">, text: string) => (chat.taskId && updateIn(text, chat.taskId)) ?? questionAnswerText(text);

/** A task chat's brief, the prompt its background task was started with: kept out of what the chat shows. */
function taskBrief(chat: Doc<"conversations">, role: string | undefined, text: string) {
  return Boolean(chat.taskId) && role === "user" && text.startsWith("\u{1F9E9}");
}

/** One chat as the list shows it (its status above all), for a window that has it open without reading the list. */
export const chatSummary = query({
  args: { key: vKey, id: v.string() },
  handler: async (ctx, args): Promise<ChatSummary | null> => {
    assertDashboardKey(args.key);
    const id = ctx.db.normalizeId("conversations", args.id);
    const chat = id ? await ctx.db.get(id) : null;
    return chat ? (await chatSummaries(ctx, [chat]))[0] ?? null : null;
  },
});

/** The chats whose title or messages hold these words, with the words around them where a message does. */
async function matching(searchThreads: (args: { text: string; threadIds: string[] }) => Promise<import("./agentStore").StoredMessage[]>, chats: Doc<"conversations">[], search: string) {
  const needle = search.toLocaleLowerCase();
  // Each channel's chats keep their messages under their own user id (agentStore.ts).
  const messages = await searchThreads({ text: search, threadIds: chats.map(chat => chat.threadId) });
  const found = new Map<string, string>(messages.map((message) => [message.threadId, message.text ?? ""]));
  const matched = chats.filter((chat) => titleOf(chat).toLocaleLowerCase().includes(needle) || found.has(chat.threadId));
  return {
    chats: matched,
    snippets: new Map(matched.map((chat) => {
      const text = shownText(chat, found.get(chat.threadId) ?? "");
      const start = Math.max(0, text.toLocaleLowerCase().indexOf(needle) - 50);
      return [chat._id, text.slice(start, start + 160)];
    })),
  };
}

export type ChatAgent = {
  id: string; runId?: Id<"runs">; conversationId?: Id<"conversations">; parentId: Id<"conversations">; title: string;
  /**
   * What it is: a background task (its own chat, or tracked in this one), an engine's own subagent (Claude's Agent tool,
   * Codex's spawn_agent), or an external worker this chat started (workers.ts).
   */
  kind: "task" | "agent" | "worker";
  /** lost: its process is gone and it never said how it ended (a worker's dead supervisor, a subagent whose run ended). */
  status: Doc<"tasks">["status"] | "lost"; engine?: EngineKind; text?: string; startedAt: number; finishedAt?: number;
  /** A worker's: the program it runs when it is not an engine Perry knows, its result file, and how its process ended. */
  program?: string; result?: string; exitCode?: number; signal?: string;
  /** When it last did anything: its chat's last message, or the task's last change. The Agents panel lists the latest first. */
  lastActiveAt: number;
  plan?: Doc<"tasks">["plan"];
  execution?: { active: boolean; label: string; finishedAt?: number };
};

async function taskExecution(ctx: QueryCtx, task: Doc<"tasks">): Promise<NonNullable<ChatAgent["execution"]>> {
  const idle = (label: string, finishedAt?: number) => ({ active: false, label, ...(finishedAt !== undefined ? { finishedAt } : {}) });
  if (task.status === "done" || task.status === "failed" || task.status === "cancelled") {
    return idle(task.status === "done" ? "Completed" : task.status === "failed" ? "Failed" : "Stopped", task.updatedAt);
  }
  if (task.completion) return idle("Result ready");
  if (task.status === "blocked") return idle(task.question ? (task.decision?.snoozedUntil ?? 0) > Date.now() ? "Snoozed" : "Needs you" : "Blocked");
  if (await pausedAt(ctx)) return idle("Paused");
  if (task.initiative && task.goalId && (await ctx.db.get(task.goalId))?.status !== "active") return idle("Goal paused");
  if (task.waiting && task.waiting.until > Date.now()) return idle("Waiting for reset");
  let turn: Doc<"codexTurns"> | null = null;
  let run: Doc<"runs"> | null = null;
  if (task.conversationId) {
    const ordinary = (row: Doc<"codexTurns">) => row.finalizedAt === undefined && row.kind !== "compact" && !row.flush && !row.checkpoint;
    for (const status of ["running", "queued", "done", "error"] as const) {
      const attempts = await ctx.db.query("codexTurns").withIndex("by_conversation_status", q => q.eq("conversationId", task.conversationId!).eq("status", status))
        .order("desc").take(MAX_QUEUED_PER_CHAT * 4);
      turn = (status === "queued" ? attempts.sort(byQueuePosition) : attempts).find(ordinary) ?? null;
      if (turn) break;
    }
    if (turn) run = await ctx.db.get(turn.runId);
  } else if (task.originRunId && task.origin) {
    run = await ctx.db.get(task.originRunId);
    if (!run || run.conversationId !== task.origin) return idle("Tracked");
    turn = await turnForRun(ctx, run._id, task.origin);
    if (run.status !== "running") return idle(run.status === "ok" ? "Result ready" : run.error === STOPPED ? "Stopped" : "Not running", run.finishedAt);
    if (!turn) {
      const steer = await ctx.db.query("codexSteers").withIndex("by_run", q => q.eq("runId", run!._id)).first();
      if (steer?.conversationId === task.origin && steer.status === "pending") return idle("Queued update");
    }
  }
  if (!turn) return idle(task.conversationId ? task.status === "queued" ? "Queued" : "Not running" : "Tracked");
  if (turn.waiting && (turn.status === "queued" || turn.retrying)) return idle("Waiting for reset");
  if (turn.retrying) return idle("Retrying");
  if (turn.status === "queued") return idle(turn.preparing ? "Preparing" : "Queued");
  if (turn.status !== "running") return idle(turn.finalizedAt === undefined ? "Finishing" : "Not running", run?.finishedAt);
  if (turn.stopRequested) return idle("Stopping");
  const runner = turn.runnerId ? await ctx.db.get(turn.runnerId) : null;
  if (turnHealth(turn, runner, Date.now()).unresponsive) return idle("Computer not responding");
  return { active: true, label: "Working" };
}

export const getChatAgents = query({
  args: { key: vKey, id: v.id("conversations") },
  handler: async (ctx, args): Promise<ChatAgent[]> => {
    assertDashboardKey(args.key);
    ownerChat(await ctx.db.get(args.id));
    // Bounded: the newest of each kind (a chat with more has long since moved on from the oldest), then oldest first
    // again, the order they were launched in, which the rows inline in the chat keep.
    const tasks = (await ctx.db.query("tasks").withIndex("by_origin", (q) => q.eq("origin", args.id)).order("desc").take(CHAT_AGENTS)).reverse();
    const native = await Promise.all((await ctx.db.query("conversations").withIndex("by_parent", (q) => q.eq("parentConversationId", args.id)).order("desc")
      .filter((q) => q.neq(q.field("providerAgent"), undefined)).take(CHAT_AGENTS)).reverse().map(async (chat): Promise<ChatAgent> => {
        const agent = chat.providerAgent!;
        // Still "running" after the turn that ran it ended (a crash, a stop): it will never report, so it is lost.
        const lost = agent.status === "running" && (await ctx.db.get(agent.runId))?.status !== "running";
        return {
          id: chat._id, kind: "agent", runId: agent.runId, conversationId: chat._id, parentId: args.id, title: chat.title ?? "Agent", status: lost ? "lost" : agent.status,
          engine: chat.engine, text: agent.text, startedAt: agent.startedAt, finishedAt: agent.finishedAt,
          lastActiveAt: Math.max(chat.lastMessageAt, agent.finishedAt ?? 0, agent.startedAt),
        };
      }));
    const workers = await Promise.all((await ctx.db.query("workers").withIndex("by_origin", (q) => q.eq("origin", args.id)).order("desc").take(CHAT_AGENTS)).reverse()
      .map((worker) => workerAgent(ctx, args.id, worker)));
    return [...native, ...workers, ...await Promise.all(tasks.map(async (task): Promise<ChatAgent> => ({
      id: task._id, kind: "task", runId: task.originRunId, conversationId: task.conversationId, parentId: args.id, title: task.title,
      status: task.status, engine: shownEngine(task) ?? task.pick?.engine, text: task.result ?? task.question ?? task.error,
      plan: task.plan,
      execution: await taskExecution(ctx, task),
      startedAt: task.createdAt,
      lastActiveAt: Math.max(task.updatedAt, task.createdAt),
      ...(["done", "failed", "cancelled"].includes(task.status) ? { finishedAt: task.updatedAt } : {}),
    })))].sort((a, b) => a.startedAt - b.startedAt);
  },
});

/** A task's engine: while it runs, where its turn was routed; once it stops, what its last turn ran on (issue #345). */
const shownEngine = (task?: Doc<"tasks"> | null) => task?.status === "running" ? task.route?.engine ?? task.ran?.engine : task?.ran?.engine ?? task?.route?.engine;

/** The newest agents of each kind a chat lists. */
const CHAT_AGENTS = 100;

/**
 * A worker as its chat's Agents panel lists it. Registered and not started yet, it is queued; supervised, running until
 * its supervisor reports its end or the sweep finds it gone. A report that could not reach this chat makes it Needs you.
 */
async function workerAgent(ctx: QueryCtx, parentId: Id<"conversations">, worker: Doc<"workers">): Promise<ChatAgent> {
  const state = worker.state ?? "running";
  const event = state === "running" ? null
    : await ctx.db.query("workerEvents").withIndex("by_event", (q) => q.eq("eventId", state === "lost" ? `${worker.eventId}:lost` : worker.eventId)).unique();
  const needsYou = event?.escalatedAt !== undefined && event.seenAt === undefined;
  const engine = (ENGINES as readonly string[]).includes(worker.engine ?? "") ? worker.engine as EngineKind : undefined;
  const ended = worker.signal ? `Killed by ${worker.signal}` : worker.exitCode ? `Exit code ${worker.exitCode}` : undefined;
  const startedAt = worker.startedAt ?? worker.createdAt;
  return {
    id: worker._id, kind: "worker", parentId, title: worker.name,
    status: needsYou ? "blocked" : state === "running" ? worker.pid === undefined ? "queued" : "running" : state === "stopped" ? "cancelled" : state,
    ...(engine ? { engine } : worker.engine ? { program: worker.engine } : {}),
    text: needsYou ? event!.escalation : [ended, worker.result].filter(Boolean).join(" · "),
    result: worker.result, startedAt, ...(worker.finishedAt !== undefined ? { finishedAt: worker.finishedAt } : {}),
    ...(worker.exitCode !== undefined ? { exitCode: worker.exitCode } : {}), ...(worker.signal ? { signal: worker.signal } : {}),
    lastActiveAt: Math.max(startedAt, worker.finishedAt ?? 0),
  };
}

export const setChatPinned = mutation({
  args: { key: vKey, id: v.id("conversations"), pinned: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const chat = ownerChat(await ctx.db.get(args.id));
    // Pinning a pinned chat again (a retry) keeps its place at the top.
    if (args.pinned === (chat.pinnedAt !== undefined)) return null;
    await ctx.db.patch(args.id, { pinnedAt: args.pinned ? Date.now() : undefined });
    return null;
  },
});

/** The owner has the chat open: what is in it now is seen. */
export const markChatSeen = mutation({
  args: { key: vKey, id: v.id("conversations") },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const chat = ownerChat(await ctx.db.get(args.id));
    if ((chat.seenAt ?? 0) < chat.lastMessageAt) await ctx.db.patch(args.id, { seenAt: Date.now() });
    return null;
  },
});

export const createChat = mutation({
  /** projectId: started inside a project, the chat is in it from its first message. */
  args: { key: vKey, projectId: v.optional(v.id("projects")), requestId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    if (args.requestId) {
      if (args.requestId.length > 128) throw new Error("Invalid request id.");
      const existing = await ctx.db.query("conversations").withIndex("by_create_request", q => q.eq("createRequestId", args.requestId)).first();
      if (existing) return existing._id;
    }
    if (args.projectId && !await ctx.db.get(args.projectId)) throw new Error("This project was deleted.");
    const threadId = await createThread(ctx, { userId: "web:dashboard", title: "New chat" });
    const engine = await defaultEngine(ctx);
    return await ctx.db.insert("conversations", {
      channel: WEB_CHANNEL,
      ...(args.requestId ? { createRequestId: args.requestId } : {}),
      externalId: `session:${threadId}`,
      threadId,
      title: "New chat",
      // On the owner's default engine, kept when that changes; with none chosen yet, it is set at the first turn.
      ...(engine ? { engine } : {}),
      access: await defaultAccess(ctx),
      lastMessageAt: Date.now(),
      ...(args.projectId ? { projectId: args.projectId } : {}),
    });
  },
});

export const renameChat = mutation({
  /**
   * `previous`: the title this device showed. Renamed meanwhile (on another device, or by Perry naming it), the rename
   * is refused with the current title rather than silently replacing it; without it, the last rename stands.
   */
  args: { key: vKey, id: v.id("conversations"), title: v.string(), previous: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const chat = ownerChat(await ctx.db.get(args.id));
    const title = args.title.trim().slice(0, 100);
    if (!title) throw new Error("Enter a chat name.");
    // Already so: nothing to write, but a name Perry is still choosing must not replace the owner's.
    if (chat.title === title) { await cancelTitle(ctx, args.id); return null; }
    // `previous` is what the device showed, so a chat without its own title compares by the name shown for it.
    if (args.previous !== undefined && args.previous !== titleOf(chat)) throw new ArgumentError(`This chat was renamed to “${titleOf(chat)}” meanwhile.`);
    await ctx.db.patch(args.id, { title });
    await cancelTitle(ctx, args.id);
    return null;
  },
});

export const deleteChat = mutation({
  /** A string, not only a live chat's id: deleting one already gone succeeds (lib/idempotency.ts). */
  args: { key: vKey, id: v.union(v.id("conversations"), v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const id = ctx.db.normalizeId("conversations", args.id);
    const found = id ? await ctx.db.get(id) : null;
    // Already deleted (a retry, or deleted on another device): what was asked for is done.
    if (!id || !found) return null;
    const chat = webChat(found);
    if ((await ctx.db.query("terminalSessions").withIndex("by_chat", q => q.eq("conversationId", id)).collect()).some(session => session.status === "running")) throw new ArgumentError("Close this chat's terminal before deleting the chat.");
    const document = await ctx.db.query("notes").withIndex("by_live_chat", (q) => q.eq("liveChatId", id)).first();
    if (document) throw new Error("This chat belongs to a Riff document. Delete the document in Riff before deleting its editing chat.");
    if ((chat.pendingTurns ?? 0) > 0) {
      throw new Error("Wait for this chat to finish before deleting it.");
    }
    const runs = await ctx.db.query("runs")
      .withIndex("by_conversation", (q) => q.eq("conversationId", id))
      .collect();
    if (runs.some((run) => run.status === "running")) {
      throw new Error("Wait for this chat to finish before deleting it.");
    }
    const computerRequests = await ctx.db.query("machineRequests").withIndex("by_chat", q => q.eq("conversationId", id)).collect();
    if (computerRequests.some(request => request.status === "running")) throw new Error("Wait for this chat's computer operation to finish before deleting it.");
    // Everything the chat owns goes with it; its files stay in the Library (settle.ts, purgeChat).
    await purgeChat(ctx, chat, "library");
    return null;
  },
});

export const branchChat = action({
  args: { key: vKey, id: v.id("conversations"), messageId: v.string() },
  handler: async (ctx, args): Promise<Id<"conversations">> => {
    assertDashboardKey(args.key);
    const source = await ctx.runQuery(internal.conversations.getWebById, { id: args.id });
    if (!source) throw new Error("Source chat was deleted.");
    const newest: Array<{ _id: string; message?: { role: string }; text?: string }> = [];
    let cursor: string | null = null;
    let found = false;
    while (true) {
      const page = await listMessages(ctx, {
        threadId: source.threadId,
        excludeToolMessages: true,
        paginationOpts: { cursor, numItems: 100 },
      });
      for (const message of page.page) {
        if (message._id === args.messageId) {
          found = true;
        }
        if (found) newest.push(message);
      }
      if (page.isDone) break;
      cursor = page.continueCursor;
    }
    if (!found) throw new Error("That message is no longer available to branch.");

    const title = `${source.title ?? "Chat"} · branch`.slice(0, 100);
    const threadId = await createThread(ctx, { userId: "web:dashboard", title });
    const history = newest.reverse()
      .filter((message) =>
        (message.message?.role === "user" || message.message?.role === "assistant") &&
        typeof message.text === "string" && message.text.trim().length > 0,
      );
    try {
      for (let start = 0; start < history.length; start += 100) {
        await saveMessages(ctx, {
          threadId,
          userId: "web:dashboard",
          order: "next",
          messages: history.slice(start, start + 100).map((message) => ({
            role: message.message!.role as "user" | "assistant",
            content: message.text!,
          })),
        });
      }
      const branchId = await ctx.runMutation(internal.conversations.createBranch, {
        parentId: source._id,
        threadId,
        title,
        messageId: args.messageId,
      });
      const keys = new Set(newest.flatMap((message) => {
        const raw = typeof message.text === "string" ? message.text : "";
        const match = raw.match(/\n?<!-- attachments:([^>]+) -->\s*$/);
        return match?.[1] ? [match[1].trim()] : [];
      }));
      await ctx.runMutation(internal.conversations.copyAttachments, {
        sourceId: source._id,
        targetId: branchId,
        messageKeys: [...keys],
      });
      return branchId;
    } catch (error) {
      await deleteThread(ctx, threadId);
      throw error;
    }
  },
});

export const searchChats = action({
  args: { key: vKey, search: v.string() },
  handler: async (ctx, args): Promise<Array<{ id: Id<"conversations">; title: string; snippet: string; lastMessageAt: number }>> => {
    assertDashboardKey(args.key);
    if (!args.search.trim()) return [];
    const chats: Doc<"conversations">[] = await ctx.runQuery(internal.conversations.listDashboard, {});
    const { chats: matched, snippets } = await matching((query) => ctx.runQuery(internal.agentStore.searchThreads, query), chats, args.search.trim());
    return matched.slice(0, 30).map((chat) => ({ id: chat._id, title: titleOf(chat), snippet: snippets.get(chat._id)!, lastMessageAt: chat.lastMessageAt }));
  },
});

export const getChat = query({
  args: { key: vKey, id: v.string() },
  handler: async (
    ctx,
    args,
  ): Promise<{ screenshot?: ChatMessage["attachments"][number]; channel: ChatSummary["channel"]; followUp?: Doc<"conversations">["followUp"]; engine?: EngineKind; moved?: Doc<"conversations">["moved"]; waiting?: { until: number; why: string }; project?: { id: Id<"projects">; name: string }; model?: string; effort?: string; access: Access; title: string; isRunning: boolean; unresponsive?: boolean; lastAliveAt?: number; lastError?: string; lastErrorCode?: TurnErrorCode; lastErrorRunId?: Id<"runs">; contact?: { id: Id<"contacts">; name: string; group: boolean; avatar?: AvatarView }; context?: { fill: number; window: number }; taskPlan?: Pick<Doc<"tasks">, "status" | "plan">; settledAt?: number; deletesAt?: number } | null> => {
    assertDashboardKey(args.key);
    const id = ctx.db.normalizeId("conversations", args.id);
    const conversation = id ? await ctx.db.get(id) : null;
    if (!conversation) return null;
    // Perry's chat with someone else (contacts.ts): the owner reads it, and does not write in it.
    const contact = conversation.contactId ? await ctx.db.get(conversation.contactId) : null;
    const isRunning = conversation.providerAgent ? conversation.providerAgent.status === "running" : await isBusy(ctx, conversation);
    const latestRun = await ctx.db.query("runs")
      .withIndex("by_conversation", (q) => q.eq("conversationId", conversation._id))
      .order("desc")
      .first();
    const running = isRunning
      ? await ctx.db.query("codexTurns")
        .withIndex("by_conversation_status", (q) => q.eq("conversationId", conversation._id).eq("status", "running"))
        .first()
      : null;
    const runner = running?.runnerId ? await ctx.db.get(running.runnerId) : null;
    const latest = running?.mediaKey ? (await ctx.db.query("chatAttachments").withIndex("by_message",
      q => q.eq("conversationId", conversation._id).eq("messageKey", running.mediaKey!)).order("desc")
      .filter(q => q.and(q.neq(q.field("screenshot"), undefined), q.eq(q.field("removedAt"), undefined))).first()) : undefined;
    const health = running ? turnHealth(running, runner, Date.now()) : null;
    const waiting = running ? undefined : (await Promise.all((["error", "queued"] as const).map(status => ctx.db.query("codexTurns")
      .withIndex("by_conversation_status", q => q.eq("conversationId", conversation._id).eq("status", status)).collect()))).flat()
      .filter(turn => turn.finalizedAt === undefined && (turn.status === "queued" || turn.status === "error" && turn.retrying))
      .sort(byQueuePosition)[0]?.waiting;
    const project = conversation.projectId ? await ctx.db.get(conversation.projectId) : null;
    const taskChoice = conversation.taskId ? await choiceForChat(ctx, conversation) : null;
    const task = conversation.taskId ? await ctx.db.get(conversation.taskId) : null;
    return {
      ...(latest ? { screenshot: { id: latest._id, url: `/api/media/${latest._id}`, fileName: latest.fileName, contentType: latest.contentType, screenshot: latest.screenshot } } : {}),
      ...(task ? { taskPlan: { status: task.status, plan: task.plan } } : {}),
      channel: conversation.channel,
      ...(!isRunning && conversation.followUp && conversation.followUp.since === (await ctx.db.query("installation").unique())?.suggestSince
        ? { followUp: conversation.followUp } : {}),
      // Its own, else the default it follows; unset while there is neither.
      engine: taskChoice?.engine ?? await engineFor(ctx, conversation),
      // Perry moved it to this engine because its own had no room (routing.moveChat).
      ...(conversation.moved ? { moved: conversation.moved } : {}),
      ...(project ? { project: { id: project._id, name: project.name } } : {}),
      model: taskChoice?.model ?? conversation.model,
      effort: taskChoice ? taskChoice.effort : conversation.effort,
      access: conversation.access ?? "supervised",
      title: titleOf(conversation),
      isRunning,
      ...(waiting ? { waiting } : {}),
      ...(health ? { unresponsive: health.unresponsive, lastAliveAt: health.lastAliveAt } : {}),
      lastError: latestRun?.status === "error" && latestRun.error ? hide(latestRun.error, await savedValues(ctx)) : undefined,
      lastErrorCode: latestRun?.status === "error" ? turnErrorCode(latestRun) : undefined,
      lastErrorRunId: latestRun?.status === "error" ? latestRun._id : undefined,
      ...(conversation.contactId ? { contact: { id: conversation.contactId, name: contact?.name ?? titleOf(conversation), group: contact?.kind === "group", ...(contact ? { avatar: avatarView(contact) } : {}) } } : {}),
      // How full its engine's context is, as its last turn said (codex.ts, recordTrace): unset until one has.
      ...(conversation.contextWindow && conversation.contextFill !== undefined ? { context: { fill: conversation.contextFill, window: conversation.contextWindow } } : {}),
      // Settled (settle.ts): the phone's chat says so, and when it goes.
      ...(isSettled(conversation) && !isRunning ? { settledAt: conversation.settledAt, deletesAt: deletesAt(conversation, (await retention(ctx)).deleteSettledDays) } : {}),
    };
  },
});

export type Activity = {
  conversationId: Id<"conversations">;
  /** The chat it is for, when that is not the one asked about. */
  chat?: string;
  running: boolean;
  startedAt: number;
  /** What it is doing now, while it runs. */
  /** `live` when it is a step Codex is on, or an approval; otherwise it is only thinking or writing between steps. */
  step?: Step & { since: number; live: boolean };
  /**
   * The step that finished last, and when. A quick step can start and finish
   * between two reports from the runner, and is never seen running; the pet
   * holds this up for a moment by its own clock instead.
   */
  recent?: Step & { since: number; endedAt: number };
  /** What it did, once it is over: "Ran 3 commands · read 2 pages". */
  summary: string;
};

/**
 * What Perry is doing, for the desktop pet (lib/activity.ts): the latest turn
 * of this chat, or with no chat given, whatever turn is running anywhere (a
 * job, a Telegram message). Null when there is nothing to say.
 */
export async function readActivity(ctx: QueryCtx, id?: Id<"conversations">): Promise<Activity | null> {
  const run = id
    ? await ctx.db.query("runs").withIndex("by_conversation", (q) => q.eq("conversationId", id!)).order("desc").first()
    : await ctx.db.query("runs").withIndex("by_status_started", (q) => q.eq("status", "running")).order("desc").first();
  if (!run) return null;
  const running = run.status === "running";
  const spans = (await ctx.db.query("runSpans").withIndex("by_run", (q) => q.eq("runId", run._id)).collect())
    .filter((span) => span.kind !== "commentary")
    .sort((a, b) => a.startedAt - b.startedAt);
  let step: Activity["step"];
  let recent: Activity["recent"];
  if (running) {
    const asking = (await ctx.db.query("approvals")
      .withIndex("by_status", (q) => q.eq("status", "pending").gt("createdAt", Date.now() - APPROVAL_TTL_MS))
      .collect()).find((row) => row.conversationId === run.conversationId);
    const live = [...spans].reverse().find((span) => span.status === "running");
    const last = spans.at(-1);
    const turn = await ctx.db.query("codexTurns").withIndex("by_conversation_status", (q) => q.eq("conversationId", run.conversationId).eq("status", "running")).first();
    const ended = last ? last.startedAt + (last.durationMs ?? 0) : run.startedAt;
    const runner = turn?.runnerId ? await ctx.db.get(turn.runnerId) : null;
    const health = turn ? turnHealth(turn, runner, Date.now()) : null;
    if (health?.unresponsive) step = { label: "Computer unresponsive", pose: "waiting", since: health.lastAliveAt, live: false };
    else if (asking) step = { ...WAITING, since: asking.createdAt, live: true };
    else if (live) step = { ...describeStep(live), since: live.startedAt, live: true };
    else step = { ...(turn && streaming(turn) ? WRITING : STARTING), since: ended, live: false };
    if (last && last.status !== "running" && last.kind !== "reasoning") recent = { ...describeStep(last), since: last.startedAt, endedAt: ended };
  }
  const chat = id ? null : await ctx.db.get(run.conversationId);
  return {
    conversationId: run.conversationId,
    ...(chat ? { chat: titleOf(chat) } : {}),
    running,
    startedAt: run.startedAt,
    ...(step ? { step } : {}),
    ...(recent ? { recent } : {}),
    summary: running ? "" : summarize(spans),
  };
}

export const getActivity = query({
  args: { key: vKey, id: v.optional(v.id("conversations")) },
  handler: async (ctx, args): Promise<Activity | null> => {
    assertDashboardKey(args.key);
    return await readActivity(ctx, args.id);
  },
});

/**
 * One run of a chat, without its steps: how it went, how many steps it took
 * and, once it is over, what they came to ("Ran 2 commands and changed 3
 * files"). The steps are read only for the run going on and for a fold the
 * owner opens (getRunSteps).
 */
export type Work = {
  runId: Id<"runs">; status: Doc<"runs">["status"]; startedAt: number; finishedAt?: number; stepCount: number; summary?: string;
  /** The owner stopped it (codex.STOPPED). */
  stopped?: true;
  /** A /compact, not a reply: the chat says "Compacting context", then "Context compacted". */
  compact?: true;
};
/** A step of a run, as the chat lists it: `label` while it runs ("Running git status"), `done` once it is over ("Ran git status"). */
export type WorkStep = Step & { id: Id<"runSpans">; name: string; text?: string; done: string; kind: Doc<"runSpans">["kind"]; status: Doc<"runSpans">["status"]; startedAt: number; durationMs?: number };
/** The runs a chat pairs with its replies: its latest, which covers the replies it shows. */
const WORK_RUNS = 50;
/** The most steps a fold lists for a run: its newest, so the one going on is always among them. */
const RUN_STEPS = 500;

/**
 * A chat's latest runs, oldest first, for the chat to pair with its replies
 * ("Worked for 46s" above each) and to show the one going on. Only the runs'
 * own rows are read, so a step written while a reply runs costs this one
 * small read, not every step of fifty runs.
 */
export const getChatRuns = query({
  args: { key: vKey, id: v.id("conversations") },
  handler: async (ctx, args): Promise<Work[]> => {
    assertDashboardKey(args.key);
    ownerChat(await ctx.db.get(args.id));
    const runs = await ctx.db.query("runs").withIndex("by_conversation", (q) => q.eq("conversationId", args.id)).order("desc").take(WORK_RUNS);
    return runs.reverse().map((run): Work => {
      // Each step but reasoning is a tool call (codex.ts, recordTrace); a run that ended before summaries were kept is summed up from those.
      const calls = run.toolCalls ?? [];
      const summary = run.summary ?? (run.status !== "running" && calls.length ? summarize(spansOfCalls(calls), { sentence: true }) : "");
      return {
        runId: run._id, status: run.status, startedAt: run.startedAt, stepCount: calls.length,
        ...(run.finishedAt !== undefined ? { finishedAt: run.finishedAt } : {}),
        ...(summary ? { summary } : {}),
        ...(run.status === "error" && run.error === STOPPED ? { stopped: true as const } : {}),
        // Commands never become messages, so only requestCompact's run carries this prompt.
        ...(run.prompt === "/compact" ? { compact: true as const } : {}),
      };
    });
  },
});

/**
 * The steps of one or more runs of a chat (the runs that went as one turn),
 * in the order they started, including commentary and reasoning.
 * `limit`: only the newest, for the one line a reply in progress shows.
 * Only runs of one of the owner's chats, and of the same one, are read.
 */
export const getRunSteps = query({
  /** `agent`: one sub-agent's steps (runSpans.agent); without it, the turn's own, as before sub-agents had any. */
  args: { key: vKey, runIds: v.array(v.id("runs")), limit: v.optional(v.number()), agent: v.optional(v.string()) },
  handler: async (ctx, args): Promise<WorkStep[]> => {
    assertDashboardKey(args.key);
    const limit = Math.max(1, Math.min(args.limit ?? RUN_STEPS, RUN_STEPS));
    const steps: WorkStep[] = [];
    let chat: Id<"conversations"> | undefined;
    for (const runId of args.runIds.slice(0, 10)) {
      const run = await ctx.db.get(runId);
      if (!run || (chat ??= run.conversationId) !== run.conversationId) continue;
      ownerChat(await ctx.db.get(run.conversationId));
      // Newest first, so a long run keeps its latest activity.
      let taken = 0;
      for await (const span of ctx.db.query("runSpans").withIndex("by_run_started", (q) => q.eq("runId", runId)).order("desc")) {
        if (span.agent !== args.agent) continue;
        steps.push({
          ...describeStep(span),
          done: describeStep(span, { done: true }).label,
          id: span._id,
          kind: span.kind,
          name: span.name,
          ...(span.kind === "commentary" || span.kind === "reasoning" || span.kind === "plan" ? { text: span.kind === "commentary" ? citedMemories(span.output).text : span.output } : {}),
          status: span.status,
          startedAt: span.startedAt,
          ...(span.durationMs !== undefined ? { durationMs: span.durationMs } : {}),
        });
        if (++taken >= limit) break;
      }
    }
    return steps.sort((a, b) => a.startedAt - b.startedAt).slice(-limit);
  },
});

/** A step opened in the chat or on Activity: what it ran, changed, saw or answered, live while it runs. */
export type StepView = StepCard & { status: Doc<"runSpans">["status"] };

/**
 * One step, as a card (lib/steps.ts), with what it links to: each file it
 * changed and the picture Perry's browser took, served by the local media
 * server (app/api/media). Loaded only when the step is opened.
 */
export const getStep = query({
  args: { key: vKey, id: v.string() },
  handler: async (ctx, args): Promise<StepView | null> => {
    assertDashboardKey(args.key);
    const id = ctx.db.normalizeId("runSpans", args.id);
    const span = id ? await ctx.db.get(id) : null;
    const run = span ? await ctx.db.get(span.runId) : null;
    if (!span || !run) return null;
    const files = span.kind === "fileChange"
      ? new Map((await ctx.db.query("chatAttachments")
        .withIndex("by_message", (q) => q.eq("conversationId", run.conversationId).eq("messageKey", stepsKey(run._id)))
        .collect()).flatMap((row) => row.localPath ? [[row.localPath, `/api/media/${row._id}`] as const] : []))
      : undefined;
    const pictureId = pictureOf(span);
    const pictureRow = pictureId ? ctx.db.normalizeId("chatAttachments", pictureId) : null;
    const picture = pictureRow ? await ctx.db.get(pictureRow) : null;
    // Only a picture registered for this chat's steps, whatever id a tool's answer carried.
    const shown = picture?.conversationId === run.conversationId && picture.messageKey === "steps" && picture.localPath ? `/api/media/${picture._id}` : undefined;
    return { ...stepCard(span, { files, ...(shown ? { picture: shown } : {}) }), status: span.status };
  },
});

/**
 * The files on this computer a chat can open, by where they are: the ones its
 * runs changed (codex.ts, linkFiles) and the ones sent in it, each with the
 * address the media server gives it. A reply's link to one of these paths
 * opens the file (components/dashboard/chat/markdown.tsx); a path not here
 * is never served.
 */
export const getChatFiles = query({
  args: { key: vKey, id: v.id("conversations") },
  handler: async (ctx, args): Promise<Array<{ path: string; url: string; name: string; contentType: string }>> => {
    assertDashboardKey(args.key);
    ownerChat(await ctx.db.get(args.id));
    const rows = await ctx.db.query("chatAttachments")
      .withIndex("by_conversation", (q) => q.eq("conversationId", args.id))
      .order("desc")
      .take(1000);
    return rows.flatMap((row) => row.localPath && !row.removedAt ? [{ path: row.localPath, url: `/api/media/${row._id}?preview`, name: row.fileName, contentType: row.contentType }] : []);
  },
});

export const getChatMessages = query({
  args: { key: vKey, id: v.string(), paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const id = ctx.db.normalizeId("conversations", args.id);
    const conversation = id ? await ctx.db.get(id) : null;
    if (!conversation) return { page: [] as ChatMessage[], isDone: true, continueCursor: "" };
    if (conversation.providerAgent) {
      const agent = conversation.providerAgent;
      const page: ChatMessage[] = args.paginationOpts.cursor !== null ? [] : [
        ...(agent.text ? [{ id: `agent-${conversation._id}-reply`, role: "assistant", text: agent.text, createdAt: agent.finishedAt ?? conversation.lastMessageAt, attachments: [] }] : []),
      ];
      return { page, isDone: true, continueCursor: "" };
    }
    const page = await listMessages(ctx, {
      threadId: conversation.threadId,
      excludeToolMessages: true,
      paginationOpts: args.paginationOpts,
    });
    const attachments = await ctx.db.query("chatAttachments")
      .withIndex("by_conversation", (q) => q.eq("conversationId", conversation._id))
      .collect();
    const attachmentMap = new Map<string, ChatMessage["attachments"]>();
    attachments.sort((a, b) => (a.position ?? a.createdAt) - (b.position ?? b.createdAt));
    for (const attachment of attachments) {
      // Deleted from the Library: the chat says so where the file was.
      if (attachment.removedAt) {
        const list = attachmentMap.get(attachment.messageKey) ?? [];
        list.push({ id: attachment._id, screenshot: attachment.screenshot, url: "", fileName: attachment.fileName, contentType: attachment.contentType, removed: true });
        attachmentMap.set(attachment.messageKey, list);
        continue;
      }
      // Local media is served by the Next.js server on the owner's machine.
      const url = attachment.localPath || attachment.storageId
        ? `/api/media/${attachment._id}`
        : null;
      if (!url) continue;
      const list = attachmentMap.get(attachment.messageKey) ?? [];
      list.push({ id: attachment._id, screenshot: attachment.screenshot, url, fileName: attachment.fileName, contentType: attachment.contentType });
      attachmentMap.set(attachment.messageKey, list);
    }
    // The chat's turns still to be saved, and every queued or running one, in index order. A long chat's finished
    // turns, each with its instructions, are not read: none of them is in flight.
    const codexTurns = (await Promise.all((["done", "error", "queued", "running"] as const).map((status) => {
      if (status === "done" || status === "error") {
        return ctx.db.query("codexTurns").withIndex("by_conversation_status_saved", (q) => q.eq("conversationId", conversation._id).eq("status", status))
          .filter((q) => q.eq(q.field("savedAt"), undefined)).collect();
      }
      return ctx.db.query("codexTurns").withIndex("by_conversation_status", (q) => q.eq("conversationId", conversation._id).eq("status", status)).collect();
    }))).flat();
    // Earlier Codex turns could finish before their media was uploaded. When
    // recovered later, their saved assistant message has no attachment marker.
    // Only turns with media of their own can be one, found by that media's key.
    const statusOrder = { done: 0, error: 1, queued: 2, running: 3 } as const;
    const withMedia = (await Promise.all([...attachmentMap.keys()].flatMap((key) => {
      const turnId = key.startsWith("codex-") ? ctx.db.normalizeId("codexTurns", key.slice(6)) : null;
      return turnId ? [ctx.db.get(turnId)] : [];
    }))).filter((turn): turn is Doc<"codexTurns"> => turn?.conversationId === conversation._id)
      .sort((a, b) => statusOrder[a.status] - statusOrder[b.status] || a._creationTime - b._creationTime || (a._id < b._id ? -1 : a._id > b._id ? 1 : 0));
    // The memories replies relied on, looked up once for the page.
    const cited = new Map<string, { id: string; text: string }>();
    for (const doc of page.page) {
      const ids = (typeof doc.text === "string" ? MEMORIES_MARKER.exec(doc.text)?.[1] : undefined)?.split(",") ?? [];
      for (const raw of ids) {
        const id = ctx.db.normalizeId("memories", raw.trim());
        const memory = id && !cited.has(id) ? await ctx.db.get(id) : null;
        if (memory) cited.set(memory._id, { id: memory._id, text: memory.text });
      }
    }
    const failureRuns = new Map<string, TurnFailure>();
    const values = await savedValues(ctx);
    for (const runId of new Set(page.page.flatMap((doc) => doc.runId ? [doc.runId] : []))) {
      const run = await ctx.db.get(runId);
      if (run?.conversationId === conversation._id && run.status === "error") failureRuns.set(runId, { errorCode: turnErrorCode(run), ...(run.error ? { error: hide(run.error, values) } : {}) });
    }
    const history = page.page.map((doc): ChatMessage => {
        const raw = typeof doc.text === "string" ? doc.text : "";
        const memories = (MEMORIES_MARKER.exec(raw)?.[1]?.split(",") ?? []).flatMap((id) => cited.get(id.trim()) ?? []);
        const marker = raw.match(/\n?<!-- attachments:([^>]+) -->\s*$/);
        const messageKey = marker?.[1]?.trim();
        const recovered = !messageKey && doc.message?.role === "assistant"
          ? withMedia.find((turn) =>
              turn.response === raw && turn.finishedAt !== undefined &&
              doc._creationTime >= turn.finishedAt &&
              doc._creationTime <= (turn.finalizedAt ?? turn.finishedAt) + 60_000 &&
              attachmentMap.has(`codex-${turn._id}`),
            )
          : undefined;
        const text = shownText(conversation, (marker ? raw.slice(0, marker.index) : raw).replace(MEMORIES_MARKER, "").replace(VOICE_PREVIEW_MARKER, "").trimEnd());
        return {
          id: doc._id,
          ...(doc.ownerReaction || doc.perryReaction ? { reactions: { owner: doc.ownerReaction, perry: doc.perryReaction } } : {}),
          ...(doc.runId ? { runId: doc.runId, failure: failureRuns.get(doc.runId) } : {}),
          attachmentKey: messageKey ?? (recovered ? `codex-${recovered._id}` : undefined),
          role: doc.message?.role ?? "assistant",
          text: doc.message?.role === "assistant" && failureRuns.get(doc.runId ?? "")?.error === STOPPED
            ? text.replace(/\n*_Stopped\._$/, "").trimEnd() : text,
          ...(conversation.taskId && updateIn(raw, conversation.taskId) !== undefined ? { taskUpdate: true as const } : {}),
          createdAt: doc._creationTime,
          ...(memories.length ? { memories } : {}),
          attachments: messageKey
            ? attachmentMap.get(messageKey) ?? []
            : recovered
              ? attachmentMap.get(`codex-${recovered._id}`) ?? []
              : [],
        };
      }).filter((message) => (message.text.trim().length > 0 || message.attachments.length > 0)
        && !taskBrief(conversation, message.role, message.text));
    // The newest page also carries what was sent and is not in the history yet, from the same read, so
    // a message never shows twice or blinks out between the outbox, its turn and the history.
    const activeOutput = new Set<string>();
    if (args.paginationOpts.cursor === null) for (const turn of codexTurns) {
      if (turn.status === "running" && !turn.codexTurnId && streaming(turn)) activeOutput.add(turn._id);
    }
    const pending = args.paginationOpts.cursor === null ? inFlight(conversation, codexTurns, await steersOf(ctx, codexTurns), activeOutput) : [];
    const saved = history.filter((message) => message.role === "user");
    const shown = pending.flatMap((entry, index): ChatMessage[] => {
      const marker = entry.prompt.match(ATTACHMENTS_MARKER);
      // Saved a moment before its turn says so: the saved copy stands.
      const copy = saved.findIndex((message) => marker?.[1]
        ? message.attachmentKey === marker[1].trim()
        : message.text === entry.text && message.createdAt >= entry.at);
      if (copy >= 0) { saved.splice(copy, 1); return []; }
      const attached = marker?.[1] ? attachmentMap.get(marker[1].trim()) ?? [] : [];
      // Still being prepared with a voice note nothing has been heard of yet: it is being transcribed.
      const transcribing = entry.runId && entry.delivery?.stage === "preparing" && !VOICE_HEARD.test(entry.text) && attached.some(isVoiceNote);
      return [{
        id: entry.runId ? `pending-${entry.runId}` : `pending-${entry.at}-${index}`,
        role: "user",
        text: entry.text,
        createdAt: entry.at,
        attachments: attached,
        ...(marker?.[1] ? { attachmentKey: marker[1].trim() } : {}),
        pending: true,
        delivery: transcribing ? { ...entry.delivery!, stage: "transcribing" } : entry.delivery,
        ...(entry.runId ? { runId: entry.runId } : {}),
        ...(entry.steer ? { steer: entry.steer } : {}),
        ...(entry.reaction ? { reactions: { perry: entry.reaction } } : {}),
        ...(entry.queued ? { queued: entry.queued } : {}),
      }];
    });
    return { ...page, page: [...shown.reverse(), ...history] };
  },
});

type InFlight = { prompt: string; text: string; at: number; delivery?: MessageDelivery; reaction?: string; queued?: QueuedTurn; runId?: Id<"runs">; steer?: ChatMessage["steer"] };

/** The live turns' steers that joined them, and those still waiting to. */
async function steersOf(ctx: QueryCtx, turns: Doc<"codexTurns">[]): Promise<Doc<"codexSteers">[]> {
  const live = turns.filter((turn) => turn.savedAt === undefined && turn.kind !== "compact" && !turn.flush && !turn.checkpoint);
  const found: Doc<"codexSteers">[] = [];
  for (const turn of live) {
    for (const status of ["pending", "applied"] as const) {
      found.push(...await ctx.db.query("codexSteers").withIndex("by_turn_status", (q) => q.eq("turnId", turn._id).eq("status", status)).collect());
    }
  }
  return found;
}

/**
 * The owner's messages not in the history yet, oldest first: in the outbox
 * until a turn takes them, then the prompt of a turn (or a steer that joined
 * it) until its reply is saved with it.
 */
function inFlight(conversation: Doc<"conversations">, turns: Doc<"codexTurns">[], steers: Doc<"codexSteers">[], activeOutput: ReadonlySet<string>): InFlight[] {
  const entry = (prompt: string, at: number): InFlight => ({ prompt, at, text: shownText(conversation, prompt.replace(ATTACHMENTS_MARKER, "").replace(VOICE_PREVIEW_MARKER, "").trimEnd()) });
  const running = turns.find((turn) => turn.status === "running") ?? null;
  const byId = new Map(turns.map((turn) => [turn._id, turn]));
  const next = running ? undefined : turns.filter((turn) => turn.status === "queued" && !turn.waiting && turn.finalizedAt === undefined).sort(byQueuePosition)[0];
  const queued = (turn: Doc<"codexTurns">): QueuedTurn => ({
    id: turn._id, conversationId: turn.conversationId, position: queuePosition(turn),
    action: turn.engine && steerable(running, turn.engine) ? "steer" : "send",
    ...(turn.preparing ? { preparing: true as const } : {}),
    ...((turn.preparing && running && turn.steerTarget === running._id) || turn === next ? { now: true as const } : {}),
    ...(turn.retryOf ? { retry: true as const } : {}),
    ...(turn.waiting ? { held: true as const } : {}),
  });
  const items: InFlight[] = [
    ...(conversation.outbox ?? []).filter((item) => item.at > Date.now() - OUTBOX_TTL_MS).map((item) => ({ ...entry(item.text, item.at), delivery: { stage: "preparing" as const } })),
    ...turns.filter((turn) => turn.savedAt === undefined && turn.kind !== "compact" && !turn.flush && !turn.checkpoint && !turn.hidden
      // A finished turn is saved a moment later; one left unsaved and unfinalized for long is not coming.
      && (turn.status === "queued" || turn.status === "running" || (turn.finalizedAt === undefined && (turn.waiting || turn.createdAt > Date.now() - OUTBOX_TTL_MS))))
      .map((turn) => {
        const intended = turn.preparing && turn.steerTarget ? byId.get(turn.steerTarget) : undefined;
        const target = intended?.status === "running" ? intended : undefined;
        const stage: MessageDelivery["stage"] = turn.waiting ? "held" : turn.stopped ? "stopped" : turn.status === "error" ? "failed"
          : turn.preparing ? "preparing" : turn.status === "queued" ? "queued"
          : turn.status === "running" && !turn.codexTurnId && !activeOutput.has(turn._id) ? "starting" : "sent";
        return { ...entry(turn.prompt, turn.createdAt), runId: turn.runId, delivery: { stage, engine: turn.engine, ...(target ? { following: true as const } : {}) },
          ...(target ? { steer: { runId: target.runId, status: "preparing" as const } } : {}),
          ...(turn.webReaction ? { reaction: turn.webReaction } : {}), ...(turn.status === "queued" ? { queued: queued(turn) } : {}) };
      }),
    ...steers.filter((steer) => !steer.hidden).map((steer) => {
      const target = byId.get(steer.turnId);
      return { ...entry(steer.prompt, steer.createdAt), runId: steer.runId,
        delivery: { stage: steer.status === "applied" ? "sent" as const : "waiting" as const, engine: steer.engine ?? target?.engine, following: true as const },
        ...(target ? { steer: { runId: target.runId, status: steer.status === "applied" ? steer.late ? "late" as const : "applied" as const : "pending" as const } } : {}) };
    }),
  ];
  return items.sort((a, b) => a.at - b.at);
}

export const generateUploadUrl = mutation({
  args: { key: vKey },
  returns: v.string(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    return await ctx.storage.generateUploadUrl();
  },
});

export const registerAttachment = mutation({
  args: {
    key: vKey,
    conversationId: v.id("conversations"),
    messageKey: v.string(),
    /** Exactly one: a Convex upload, or where the local media server saved it. */
    storageId: v.optional(v.id("_storage")),
    localPath: v.optional(v.string()),
    fileName: v.string(),
    contentType: v.string(),
    size: v.number(),
    /** A file staged for an edit, rather than an already sent message. */
    editOf: v.optional(v.string()),
    /** Sent from the desktop pet, as the Library says where it came from. */
    from: v.optional(v.literal("pet")),
  },
  returns: v.id("chatAttachments"),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const chat = ownerChat(await ctx.db.get(args.conversationId));
    const editOf = args.editOf ? ctx.db.normalizeId("agentMessages", args.editOf) : null;
    if (args.editOf) {
      const message = editOf ? await ctx.db.get(editOf) : null;
      if (chat.channel !== WEB_CHANNEL || message?.threadId !== chat.threadId || message.message.role !== "user") {
        throw new ArgumentError("That message changed. Cancel this edit and open it again.");
      }
      const existing = await ctx.db.query("chatAttachments")
        .withIndex("by_message", (q) => q.eq("conversationId", args.conversationId).eq("messageKey", args.messageKey)).collect();
      const uploaded = existing.find((item) => item.editOf === args.editOf && item.localPath === args.localPath && item.storageId === args.storageId);
      if (uploaded) return uploaded._id;
    }
    if (!args.fileName.trim() || args.size <= 0 || args.size > 50 * 1024 * 1024) {
      throw new Error("Attachments must be between 1 byte and 50 MB.");
    }
    if (Boolean(args.storageId) === Boolean(args.localPath)) throw new Error("Attach either an upload or a local file.");
    if (args.localPath && !ABSOLUTE_PATH.test(args.localPath)) throw new Error("Local files need an absolute path.");
    const stored = args.storageId ? await ctx.storage.getMetadata(args.storageId) : null;
    if (args.storageId && !stored) throw new Error("Upload could not be found.");
    const id = await ctx.db.insert("chatAttachments", {
      conversationId: args.conversationId,
      messageKey: args.messageKey,
      ...(editOf ? { editOf } : {}),
      storageId: args.storageId,
      localPath: args.localPath,
      fileName: args.fileName.trim().slice(0, 200),
      contentType: args.contentType || stored?.contentType || "application/octet-stream",
      size: args.size,
      createdAt: Date.now(),
    });
    await indexInLibrary(ctx, id, args.from ? { from: args.from } : {});
    return id;
  },
});

/**
 * A file an app sent to an address from generateUploadUrl, attached for a message about to be sent: pass the id
 * and `messageKey` to sendChat. Asked again for the same upload, as after a lost answer, it gives the same id.
 */
export const attachStorage = mutation({
  args: { key: vKey, conversationId: v.id("conversations"), messageKey: v.string(), storageId: v.id("_storage"), name: v.string(), mime: v.string() },
  returns: v.id("chatAttachments"),
  handler: async (ctx, args): Promise<Id<"chatAttachments">> => {
    assertDashboardKey(args.key);
    if (ownerChat(await ctx.db.get(args.conversationId)).contactId) throw new ArgumentError("This is Perry's chat with someone else, which you only read.");
    // It goes into the message as a marker, so it holds nothing that would end one.
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(args.messageKey)) throw new ArgumentError("Invalid message key.");
    const stored = await ctx.storage.getMetadata(args.storageId);
    if (!stored) throw new ArgumentError("The upload could not be found. Upload the file again.");
    const existing = (await ctx.db.query("chatAttachments")
      .withIndex("by_message", (q) => q.eq("conversationId", args.conversationId).eq("messageKey", args.messageKey)).collect())
      .find((item) => item.storageId === args.storageId);
    if (existing) return existing._id;
    return await ctx.runMutation(api.dashboard.registerAttachment, {
      key: args.key, conversationId: args.conversationId, messageKey: args.messageKey,
      storageId: args.storageId, fileName: args.name, contentType: args.mime, size: stored.size,
    });
  },
});

export const sendChat = mutation({
  args: {
    key: vKey,
    id: v.id("conversations"),
    text: v.string(),
    /** Perry Live: words heard while the owner is still talking, under this speech hold (screen.voice). */
    voicePreview: v.optional(v.string()),
    /** Perry Live: the whole utterance. Releases its speech hold in this transaction. */
    voiceFinal: v.optional(v.string()),
    requestId: v.optional(v.string()),
    attachmentIds: v.optional(v.array(v.id("chatAttachments"))),
    messageKey: v.optional(v.string()),
    runnerId: v.optional(v.id("runners")),
    /** A fresh composer also sends inherited picks. Only learn from an explicit change. */
    pickedModel: v.optional(v.boolean()),
    /** The model picked in the composer. Unset keeps the chat's current one. */
    model: v.optional(v.string()),
    /** The engine of that model; another than the chat's moves the chat there. Unset keeps the chat's. */
    engine: v.optional(vEngine),
    /** Picked in the composer before the chat existed; "" is the model's default. Unset keeps the chat's. */
    effort: v.optional(v.string()),
    access: v.optional(vAccess),
    mode: v.optional(v.union(v.literal("auto"), v.literal("queue"))),
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);

    const text = args.text.trim();
    const attachmentIds = args.attachmentIds ?? [];
    if (text.length === 0 && attachmentIds.length === 0) return null;
    const chat = ownerChat(await ctx.db.get(args.id));
    const payload = JSON.stringify({ voicePreview: args.voicePreview, voiceFinal: args.voiceFinal, text, attachmentIds, messageKey: args.messageKey, mode: args.mode ?? "auto", runnerId: args.runnerId });
    if (args.requestId) {
      if (args.requestId.length > 128) throw new Error("Invalid request id.");
      const receipt = await ctx.db.query("chatSends").withIndex("by_request", q => q.eq("conversationId", args.id).eq("requestId", args.requestId!)).first();
      if (receipt) {
        if (receipt.payload !== payload) throw new Error("This send id already belongs to another message.");
        return null;
      }
    }
    const holds = liveSpeech(chat);
    if (args.voicePreview && (args.voiceFinal || !holds.some(item => item.id === args.voicePreview))) throw new Error("That voice preview expired.");
    // A preview keeps its hold alive. The final message releases it with the send.
    const speech = args.voicePreview ? holds.map(item => item.id === args.voicePreview ? { ...item, startedAt: Date.now() } : item)
      : args.voiceFinal ? holds.filter(item => item.id !== args.voiceFinal) : undefined;
    // What is written here would reach them as Perry's; the owner tells Perry what to say in their own chat.
    if (chat.contactId) throw new Error("This is Perry's chat with someone else. To have Perry tell them something, ask in your own chat.");
    // Paused, the message is not sent; it stays in the box for when he is back (pause.ts).
    await assertRunning(ctx);
    // Reserve durable queue capacity before asynchronous preparation.
    await assertQueueRoom(ctx, chat);
    const messageKey = args.messageKey?.trim() || crypto.randomUUID();
    const attachments = await Promise.all(attachmentIds.map((id) => ctx.db.get(id)));
    if (attachmentIds.length > 10 || new Set(attachmentIds).size !== attachmentIds.length) throw new Error("A message can have up to 10 different attachments.");
    if (attachments.some((attachment) => !attachment || attachment.removedAt || attachment.conversationId !== args.id || attachment.messageKey !== messageKey)) {
      throw new Error("One of the attachments is no longer available.");
    }
    const said = args.voicePreview ? `${text}\n\n<!-- ${VOICE_PREVIEW} -->` : text;
    const prompt = attachmentIds.length > 0 || args.messageKey
      ? `${said}\n\n<!-- attachments: ${messageKey} -->`.trim()
      : said;
    // The first message titles a new chat at once; a runner names it properly soon after.
    const first = chat.title === "New chat";
    // Cut by characters, not UTF-16 units, so an emoji at the 80th place is never left as half a surrogate pair.
    const title = first ? Array.from(text || "Attached files").slice(0, 80).join("") : chat.title;
    if (args.pickedModel && args.model !== undefined) await modelPicked(ctx, chat, args.engine ?? chat.engine, args.model, text);
    const computer = args.runnerId ? await chooseComputer(ctx, chat, args.runnerId, args.engine, args.model) : {};
    if (first) await requestTitle(ctx, args.id, text, title!);
    const web = chat.channel === WEB_CHANNEL;
    await ctx.db.patch(args.id, {
      lastMessageAt: Date.now(),
      followUp: undefined,
      // Writing in it, the owner has seen what is there; the reply is unseen until they look.
      seenAt: Date.now(),
      title,
      // A messaging app's chat shows its turns as they run (isBusy), whichever side sent them.
      ...(web ? { pendingTurns: (chat.pendingTurns ?? 0) + 1 } : {}),
      ...(args.model !== undefined ? pickPatch(chat, args.model, args.engine, await engineFor(ctx, chat)) : {}),
      ...(args.effort !== undefined ? { effort: args.effort.trim() || (chat.taskId ? "" : undefined) } : {}),
      ...(args.access !== undefined ? { access: args.access } : {}),
      ...computer,
      ...(speech ? { liveSpeech: speech.length ? speech : undefined } : {}),
    });

    const preparingId = await ctx.runMutation(internal.codex.prepareTurn, { conversationId: chat._id, prompt, queue: args.mode === "queue" });
    if (args.voicePreview) await ctx.db.patch(preparingId, { voicePreview: args.voicePreview });
    if (args.requestId) await ctx.db.insert("chatSends", { conversationId: chat._id, requestId: args.requestId, payload, createdAt: Date.now() });

    // Sent while a reply is running, this joins that reply (see codex.enqueueTurn).
    // Written in a Telegram or WhatsApp chat, it is that chat's turn, so the reply goes to the phone too.
    await ctx.scheduler.runAfter(0, internal.brain.handleTurn, {
      channel: chat.channel,
      externalId: chat.externalId,
      text: prompt,
      title: chat.title,
      attachmentIds,
      preparingId,
      ...(web ? {} : { fromWeb: true }),
    });
    return null;
  },
});

export const sendReceipt = query({
  args: { key: vKey, id: v.id("conversations"), requestId: v.string() },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    ownerChat(await ctx.db.get(args.id));
    return Boolean(await ctx.db.query("chatSends").withIndex("by_request", q => q.eq("conversationId", args.id).eq("requestId", args.requestId)).first());
  },
});

/**
 * Atomically replace a message and its later replies, then resend on a fresh engine session.
 * Messages are immutable revisions: an edit's source id must still exist in this transaction.
 * A running reply must finish (or be stopped) before saving, as for regeneration.
 */
export const rewindChat = mutation({
  args: {
    key: vKey, id: v.id("conversations"), messageId: v.string(), text: v.optional(v.string()),
    attachmentIds: v.optional(v.array(v.id("chatAttachments"))),
    requestId: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    const chat = ownerChat(await ctx.db.get(args.id));
    if (chat.channel !== WEB_CHANNEL || chat.contactId) throw new ArgumentError("Only your own web messages can be edited.");
    if (args.requestId && chat.lastRewindRequest === args.requestId) return null;
    await assertRunning(ctx);
    const targetId = ctx.db.normalizeId("agentMessages", args.messageId);
    const target = targetId ? await ctx.db.get(targetId) : null;
    if (!target || target.threadId !== chat.threadId) throw new ArgumentError("That message changed. Cancel this edit and open it again.");
    if ((args.text !== undefined || args.attachmentIds !== undefined) && target.message.role !== "user") {
      throw new ArgumentError("Only your own messages can be edited.");
    }
    const sent = target.message.role === "user" ? target : await ctx.db.query("agentMessages")
      .withIndex("by_thread_order", (q) => q.eq("threadId", target.threadId).lte("order", target.order))
      .order("desc").filter((q) => q.eq(q.field("message.role"), "user")).first();
    if (!sent) throw new ArgumentError("That message is no longer in this chat.");
    const replaced = await ctx.db.query("agentMessages")
      .withIndex("by_thread_order", (q) => q.eq("threadId", sent.threadId).gte("order", sent.order)).collect();
    if (chat.taskId && replaced.some((message) => message.message.role === "user" && updateIn(message.text ?? "", chat.taskId!) !== undefined)) {
      throw new ArgumentError("That would remove an update you sent to this task.");
    }
    const raw = sent.text;
    const marker = raw.match(ATTACHMENTS_MARKER);
    const originalKey = marker?.[1]?.trim();
    const original = originalKey ? await ctx.db.query("chatAttachments")
      .withIndex("by_message", (q) => q.eq("conversationId", chat._id).eq("messageKey", originalKey)).collect() : [];
    original.sort((a, b) => (a.position ?? a.createdAt) - (b.position ?? b.createdAt));
    const originalIds = new Set(original.map((item) => item._id));
    const text = (args.text ?? (marker ? raw.slice(0, marker.index) : raw)).trim();
    let attachmentIds = args.attachmentIds ?? original.map((item) => item._id);
    if (attachmentIds.length > 10 || new Set(attachmentIds).size !== attachmentIds.length) throw new ArgumentError("A message can have up to 10 different attachments.");
    const files = await Promise.all(attachmentIds.map((id) => ctx.db.get(id)));
    for (const file of files) {
      if (!file || file.conversationId !== chat._id || (!originalIds.has(file._id) &&
        (!args.requestId || file.editOf !== sent._id || file.messageKey !== args.requestId || file.removedAt))) {
        throw new ArgumentError("One of the attachments is no longer available for this edit.");
      }
    }
    if (!text && !files.some((file) => file && !file.removedAt)) throw new ArgumentError("The message is empty. Use Delete chat to remove it instead.");
    // Keep files and other messages' references intact. Each edited set has its own ordered references.
    let messageKey = originalKey;
    if (args.attachmentIds !== undefined) {
      if (!args.requestId) throw new ArgumentError("This edit needs a request id.");
      messageKey = `edit-${args.requestId}`;
      attachmentIds = [];
      for (const [position, file] of files.entries()) {
        if (!file) continue;
        attachmentIds.push(await ctx.db.insert("chatAttachments", {
          conversationId: chat._id, messageKey, position,
          localPath: file.localPath, storageId: file.storageId,
          libraryId: file.libraryId, originPath: file.originPath, originRunnerId: file.originRunnerId,
          fileName: file.fileName, contentType: file.contentType, size: file.size,
          createdAt: Date.now(), ...(file.removedAt ? { removedAt: file.removedAt } : {}),
        }));
      }
    }
    await ctx.runMutation(internal.conversations.rewind, { id: chat._id });
    await deleteMessages(ctx, replaced.map((message) => message._id));
    const prompt = attachmentIds.length ? `${text}\n\n<!-- attachments: ${messageKey} -->`.trim() : text;
    await ctx.db.patch(chat._id, {
      recallDigest: undefined,
      ...(args.requestId ? { lastRewindRequest: args.requestId } : {}),
      outbox: [{ text: prompt, at: Date.now() }],
    });
    // A voice note not yet heard (one added by this edit) is transcribed before the turn, which needs the
    // turn reserved first, as sendChat does; one resent with its transcript keeps it (brain.handleTurn).
    const unheard = !VOICE_HEARD.test(text) && files.some((file) => file && !file.removedAt && isVoiceNote(file));
    const preparingId = unheard ? await ctx.runMutation(internal.codex.prepareTurn, { conversationId: chat._id, prompt }) : undefined;
    await ctx.scheduler.runAfter(0, internal.brain.handleTurn, {
      channel: WEB_CHANNEL, externalId: chat.externalId, text: prompt, title: chat.title, attachmentIds,
      ...(preparingId ? { preparingId } : {}),
    });
    return null;
  },
});

/** Stop the chat's running reply, keeping what it has written so far. */
export const stopChat = mutation({
  args: { key: vKey, id: v.id("conversations") },
  returns: v.number(),
  handler: async (ctx, args): Promise<number> => {
    assertDashboardKey(args.key);
    ownerChat(await ctx.db.get(args.id));
    return await ctx.runMutation(internal.codex.requestStop, { conversationId: args.id });
  },
});

/** /reset: save what is worth keeping from this chat to memory, then start it afresh. Says what happened. */
export const resetChat = action({
  args: { key: vKey, id: v.id("conversations") },
  returns: v.string(),
  handler: async (ctx, args): Promise<string> => {
    assertDashboardKey(args.key);
    return await ctx.runAction(internal.brain.resetChat, { id: args.id });
  },
});

/** /compact: what matters goes to memory first (a checkpoint), then the chat's engine session is summarised. Null when there is nothing to compact yet. */
export const compactChat = action({
  args: { key: vKey, id: v.id("conversations") },
  returns: v.union(v.null(), v.id("codexTurns")),
  handler: async (ctx, args): Promise<Id<"codexTurns"> | null> => {
    assertDashboardKey(args.key);
    return await ctx.runAction(internal.brain.compactChat, { id: args.id });
  },
});

/** How a /compact is going, for the composer to report when it is done. */
export const getCompaction = query({
  args: { key: vKey, id: v.id("codexTurns") },
  handler: async (ctx, args): Promise<{ status: Doc<"codexTurns">["status"]; error?: string } | null> => {
    assertDashboardKey(args.key);
    const turn = await ctx.db.get(args.id);
    return turn?.kind === "compact" ? { status: turn.status, error: turn.error } : null;
  },
});

/**
 * Pick this chat's model. Unset means its engine's default. Another engine's
 * model moves the chat to that engine, which picks up from the chat so far.
 */
export const setChatModel = mutation({
  args: { key: vKey, id: v.id("conversations"), model: v.optional(v.string()), engine: v.optional(vEngine) },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    const chat = ownerChat(await ctx.db.get(args.id));
    const picks = pickPatch(chat, args.model, args.engine, await engineFor(ctx, chat));
    const catalog = await engineModels(ctx, await chatRunner(ctx, chat));
    if (args.model && catalog.length && !catalog.some(option => option.id === args.model && option.engine === (picks.engine ?? chat.engine))) throw new Error("This model is unavailable on this chat's computer. Refresh its model list.");
    await modelPicked(ctx, chat, args.engine ?? chat.engine, args.model);
    await ctx.db.patch(args.id, picks);
    return null;
  },
});

/** Pick this chat's thinking level. Unset means the model's default. */
export const setChatEffort = mutation({
  args: { key: vKey, id: v.id("conversations"), effort: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    const chat = ownerChat(await ctx.db.get(args.id));
    await ctx.db.patch(args.id, { effort: args.effort?.trim().toLowerCase() || (chat.taskId ? "" : undefined) });
    return null;
  },
});

/** Ask, Auto or Full access for this chat, at once: a reply already running follows it too. */
export const setChatAccess = mutation({
  args: { key: vKey, id: v.id("conversations"), access: vAccess },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    ownerChat(await ctx.db.get(args.id));
    await ctx.db.patch(args.id, { access: args.access });
    await accessChanged(ctx, args.id, args.access);
    return null;
  },
});

/** The access new chats start with, for Settings and the composer of a chat not yet sent. */
/**
 * A new chat starts on the owner's default engine, with the model and
 * thinking level of the chat on it written in last, so a pick carries over
 * without a setting of its own. A scheduled job's chat has its own model, and
 * is passed over. No engine while the owner has not chosen one. `at`: when that
 * chat was last written in, which tells the phone whether Perry knows of the
 * new chat it has just sent.
 */
export const getLastPicks = query({
  args: { key: vKey },
  handler: async (ctx, args): Promise<{ engine?: EngineKind; model?: string; effort?: string; at?: number }> => {
    assertDashboardKey(args.key);
    const engine = await defaultEngine(ctx);
    if (!engine) return {};
    const recent = await ctx.db.query("conversations")
      .withIndex("by_channel_last", (q) => q.eq("channel", WEB_CHANNEL))
      .order("desc")
      .take(20);
    // A chat sent from the composer always has its model; the welcome chat and the like leave it unset.
    const last = recent.find((chat) => !chat.jobId && chat.model && chat.engine === engine);
    return { engine, model: last?.model, effort: last?.effort, at: last?.lastMessageAt };
  },
});

/** Quiet hours and the day's limit for Perry's own messages (notify.ts), and what is waiting because of them. */
export const getManners = query({
  args: { key: vKey },
  handler: async (ctx, args): Promise<{ quietHours?: { start: string; end: string }; dailyLimit?: number; waiting: number; notices: Record<NoticeClass, boolean>; quietImportant: boolean; briefAt: string; rhythm: ReturnType<typeof summary> }> => {
    assertDashboardKey(args.key);
    const install = await ctx.db.query("installation").first();
    const waiting = (await ctx.db.query("sent").withIndex("by_sent", (q) => q.eq("sentAt", undefined)).collect()).length;
    const rhythm = await ctx.db.query("rhythm").first();
    return { ...(install?.quietHours ? { quietHours: install.quietHours } : {}), ...(install?.dailyLimit ? { dailyLimit: install.dailyLimit } : {}), waiting,
      notices: Object.fromEntries(NOTICE_CLASSES.map((kind) => [kind, noticeOn(install?.notices, kind)])) as Record<NoticeClass, boolean>, quietImportant: install?.quietImportant === true, briefAt: briefTime(install, rhythm), rhythm: summary(install, rhythm) };
  },
});

export const setManners = mutation({
  args: { key: vKey, quietHours: v.optional(v.object({ start: v.string(), end: v.string() })), dailyLimit: v.optional(v.number()), setting: v.optional(v.union(v.literal("quietHours"), v.literal("dailyLimit"))) },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    await ctx.runMutation(internal.installation.setManners, { quietHours: args.quietHours, dailyLimit: args.dailyLimit, setting: args.setting });
    return null;
  },
});

/** Which of Perry's own notices may speak, and whether quiet hours let an urgent one through: Settings → Messages from Perry. */
export const setNotices = mutation({
  args: { key: vKey, notices: v.optional(vNotices), quietImportant: v.optional(v.boolean()), briefAt: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    await ctx.runMutation(internal.installation.setNotices, { notices: args.notices, quietImportant: args.quietImportant, briefAt: args.briefAt });
    return null;
  },
});

export const getDefaultAccess = query({
  args: { key: vKey },
  handler: async (ctx, args): Promise<Access> => {
    assertDashboardKey(args.key);
    return await defaultAccess(ctx);
  },
});

export const setDefaultAccess = mutation({
  args: { key: vKey, access: vAccess },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    await ctx.runMutation(internal.installation.setDefaultAccess, { access: args.access });
    return null;
  },
});

/** The engine Perry uses unless a chat or job picks another, for the welcome page, Settings and the composer. Null until chosen. */
export const getDefaultEngine = query({
  args: { key: vKey },
  handler: async (ctx, args): Promise<EngineKind | null> => {
    assertDashboardKey(args.key);
    return (await defaultEngine(ctx)) ?? null;
  },
});

/** The owner chose the default engine: new chats start on it, and chats that follow it move to it from their next turn. */
export const setDefaultEngine = mutation({
  args: { key: vKey, engine: vEngine },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    await ctx.runMutation(internal.installation.setDefaultEngine, { engine: args.engine });
    return null;
  },
});

/** The engine chosen for chats with other people (and work that reads without shell or files), for Settings. Null until chosen. */
export const getGuestEngine = query({
  args: { key: vKey },
  handler: async (ctx, args): Promise<EngineKind | null> => {
    assertDashboardKey(args.key);
    return (await guestEngine(ctx)) ?? null;
  },
});

/**
 * The owner chose the engine for chats with other people: only one that a
 * computer can lock down (no shell, files or computer). Null goes back to the
 * default engine, which serves them while it can be locked down.
 */
export const setGuestEngine = mutation({
  args: { key: vKey, engine: v.union(vEngine, v.null()) },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    if (args.engine && !(await liveRunners(ctx)).some((runner) => engineLockable(runner, args.engine!))) {
      throw new ArgumentError(`${ENGINE_LABELS[args.engine]} can't be locked down, so it can't take chats with other people.`);
    }
    await ctx.runMutation(internal.installation.setGuestEngine, { engine: args.engine });
    return null;
  },
});

// --- Keyboard shortcuts ----------------------------------------------------

export type ShortcutsView = {
  shortcuts: Shortcuts;
  /**
   * The desktop pet, as it last checked in: whether it is running, and each of its global shortcuts' standing, by id;
   * for Talk, why its keys can only be tapped (`hold`), where holding them does not work.
   */
  pet: { running: boolean; keys: Partial<Record<string, { hotkey?: string; error?: string; hold?: string }>> };
};

export const getShortcuts = query({
  args: { key: vKey },
  handler: async (ctx, args): Promise<ShortcutsView> => {
    assertDashboardKey(args.key);
    const install = await ctx.db.query("installation").first();
    // The pet on Perry's own computer while it runs; otherwise the one heard from last, on another computer.
    const pets = (await ctx.db.query("petPresence").collect()).sort((a, b) => b.seenAt - a.seenAt);
    const now = Date.now();
    const pet = pets.find((row) => !row.device && petRunning(row, now)) ?? pets.find((row) => petRunning(row, now)) ?? pets[0];
    return {
      shortcuts: resolveShortcuts(install?.shortcuts),
      pet: { running: Boolean(pet && petRunning(pet, now)), keys: { talk: { hotkey: pet?.hotkey, error: pet?.hotkeyError, hold: pet?.hotkeyHold }, ...pet?.keys } },
    };
  },
});

/** Change a shortcut, or with null put it back to its default. Two shortcuts cannot share keys. */
export const setShortcut = mutation({
  args: { key: vKey, id: v.string(), accelerator: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    if (!(SHORTCUT_IDS as string[]).includes(args.id)) throw new Error("There is no such shortcut.");
    const install = await ctx.db.query("installation").first();
    if (!install) throw new Error("Run pnpm run setup first.");
    const saved = { ...install.shortcuts };
    if (args.accelerator === null) delete saved[args.id];
    else {
      const problem = problemWith(args.accelerator);
      if (problem) throw new Error(problem);
      const current = resolveShortcuts(saved);
      const clash = SHORTCUT_IDS.find((id) => id !== args.id && current[id] === args.accelerator);
      if (clash) throw new Error(`That is already the shortcut for ${SHORTCUTS[clash].label}.`);
      if (args.accelerator === SHORTCUTS[args.id as ShortcutId].default) delete saved[args.id];
      else saved[args.id] = args.accelerator;
    }
    await ctx.db.patch(install._id, { shortcuts: saved });
    return null;
  },
});

// --- Memories ------------------------------------------------------------

export type MemoryView = {
  id: string;
  forgetAt?: number;
  forgetError?: string;
  text: string;
  tags: string[];
  source: string;
  kind: "profile" | "core" | "daily";
  day?: string;
  origin?: "owner" | "tool" | "job";
  createdAt: number;
  editedAt?: number;
  /** Kept to one chat: that chat, and its title. */
  chatId?: string;
  chat?: string;
  /** Kept to a project: that project, and its name. */
  projectId?: string;
  project?: string;
};

/** Brain-backed and legacy memories together. About me is edited as a
 * document above these rows, and ordinary note blocks belong to Notes. */
export const knownMemories = query({
  args: { key: vKey, paginationOpts: paginationOptsValidator },
  handler: async (ctx, { key, paginationOpts }) => {
    assertDashboardKey(key);
    const result = await ctx.db.query("memories").order("desc")
      .filter(q => q.and(q.eq(q.field("supersededBy"), undefined), q.neq(q.field("kind"), "page"),
        q.or(q.neq(q.field("kind"), "profile"), q.eq(q.field("pageId"), undefined))))
      .paginate(paginationOpts);
    return { ...result, page: result.page.map(m => ({
      id: m._id, text: m.text, day: m.day, section: m.section, archived: !!m.archivedAt, outside: m.origin === "tool",
      scope: m.conversationId ? "One chat" : m.projectId ? "One project" : "Everywhere",
    })) };
  },
});

export const listMemories = query({
  args: { key: vKey, query: v.optional(v.string()), kind: v.optional(vMemoryKind) },
  handler: async (ctx, args): Promise<MemoryView[]> => {
    assertDashboardKey(args.key);
    // Memories only: a page's lines are searched with them elsewhere (pages.search), not listed here.
    const found = await ctx.runQuery(internal.memories.search, {
      query: args.query ?? "",
      limit: 25,
      kind: args.kind,
      everywhere: true,
      memoriesOnly: true,
      // Older memories, from before they were lines in pages; those are read and edited in their pages.
      loose: true,
    }) as MemoryView[];
    // A memory kept to one chat or one project says which.
    return await Promise.all(found.map(async (memory) => {
      const stored = await ctx.db.get(memory.id as Id<"memories">);
      memory = { ...memory, forgetAt: stored?.forgetAt, forgetError: stored?.forgetError };
      if (memory.projectId) {
        const project = await ctx.db.get(memory.projectId as Id<"projects">);
        return { ...memory, project: project?.name ?? "a deleted project" };
      }
      if (!memory.chatId) return memory;
      const chat = await ctx.db.get(memory.chatId as Id<"conversations">);
      return { ...memory, chat: chat ? titleOf(chat) : "a deleted chat" };
    }));
  },
});

export const addMemory = mutation({
  args: { key: vKey, text: v.string(), tags: v.optional(v.array(v.string())), kind: v.optional(vMemoryKind) },
  /** Why the memory was refused, such as a full layer; null once saved. */
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, args): Promise<string | null> => {
    assertDashboardKey(args.key);
    const text = args.text.trim();
    if (text.length === 0) return null;

    await ctx.runMutation(internal.memories.add, {
      text,
      tags: args.tags ?? [],
      source: "dashboard",
      kind: args.kind,
      origin: "owner",
      by: "owner",
    });
    return null;
  },
});

/** Change a memory's words; returns why not, such as a full layer, or null once saved. */
export const editMemory = mutation({
  args: { key: vKey, id: v.string(), text: v.string() },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, args): Promise<string | null> => {
    assertDashboardKey(args.key);
    const result: { saved: boolean; error?: string } = await ctx.runMutation(internal.memories.edit, { id: args.id, text: args.text });
    return result.error ?? null;
  },
});

export const deleteMemory = mutation({
  args: { key: vKey, id: v.string() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    await ctx.runMutation(internal.memories.removeMany, { ids: [args.id] });
    return null;
  },
});

/** The server owns the deadline; a toast only offers the matching Undo action. */
export const forgetMemory = mutation({
  args: { key: vKey, id: v.id("memories") },
  returns: v.number(),
  handler: async (ctx, args): Promise<number> => {
    assertDashboardKey(args.key);
    const memory = await ctx.db.get(args.id);
    if (!memory || memory.kind === "page") throw new Error("This memory is no longer available.");
    if (memory.forgetAt !== undefined) return memory.forgetAt;
    const at = Date.now() + 5_000;
    await ctx.db.patch(args.id, { forgetAt: at, forgetError: undefined });
    await ctx.scheduler.runAt(at, internal.dashboard.finishForgettingMemory, { id: args.id, at });
    return at;
  },
});

export const undoForgetMemory = mutation({
  args: { key: vKey, id: v.id("memories"), at: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => {
    assertDashboardKey(args.key);
    const memory = await ctx.db.get(args.id);
    // A stale toast must never undo a later Forget, or extend the deadline.
    if (!memory || memory.forgetAt !== args.at || Date.now() >= args.at) return false;
    await ctx.db.patch(args.id, { forgetAt: undefined });
    return true;
  },
});

export const finishForgettingMemory = internalMutation({
  args: { id: v.id("memories"), at: v.number() },
  handler: async (ctx, args): Promise<void> => {
    const memory = await ctx.db.get(args.id);
    if (!memory || memory.forgetAt !== args.at) return;
    try {
      await ctx.runMutation(internal.memories.removeMany, { ids: [args.id] });
    } catch {
      // The nested mutation rolls back on failure. Restore the row with an
      // error that is also visible after a reload, instead of hiding it forever.
      await ctx.db.patch(args.id, { forgetAt: undefined, forgetError: "Perry could not forget this memory. Try again." });
    }
  },
});

// --- Activity ------------------------------------------------------------

export type RunView = {
  id: string;
  sessionId: Id<"conversations">;
  threadId?: string;
  chatTitle: string;
  channel: string;
  prompt: string;
  status: string;
  steps?: number;
  toolCalls?: string[];
  model?: string;
  /** What it ran on, who chose it and why (lib/routing.ts). */
  route?: Doc<"runs">["route"];
  totalTokens?: number;
  usage?: Doc<"runs">["usage"];
  error?: string;
  startedAt: number;
  durationMs?: number;
};

export const listRuns = query({
  args: { key: vKey, conversationId: v.optional(v.string()) },
  handler: async (ctx, args): Promise<RunView[]> => {
    assertDashboardKey(args.key);
    const conversationId = args.conversationId === undefined ? undefined : ctx.db.normalizeId("conversations", args.conversationId);
    if (conversationId === null) return [];
    return await ctx.runQuery(internal.runs.recent, { limit: 100, conversationId });
  },
});

export type SpanView = {
  desktop?: Doc<"runSpans">["desktop"];
  id: string;
  kind: Doc<"runSpans">["kind"];
  name: string;
  status: Doc<"runSpans">["status"];
  startedAt: number;
  durationMs?: number;
  input?: string;
  output?: string;
};

/** One run's trace, loaded only when its row is opened. */
export const runTrace = query({
  args: { key: vKey, runId: v.id("runs") },
  handler: async (ctx, args): Promise<SpanView[]> => {
    assertDashboardKey(args.key);
    return await ctx.runQuery(internal.runs.spans, { runId: args.runId });
  },
});

export const listActivitySessions = query({
  args: { key: vKey },
  handler: async (ctx, args): Promise<Array<{
    id: Id<"conversations">;
    title: string;
    channel: "telegram" | "web" | "whatsapp";
  }>> => {
    assertDashboardKey(args.key);
    const conversations: Doc<"conversations">[] = await ctx.runQuery(internal.conversations.list, {});
    return conversations.map((chat) => ({
      id: chat._id,
      title: chat.title ?? (chat.channel === "web" ? "Untitled chat" : "Telegram chat"),
      channel: chat.channel,
    }));
  },
});

export const getStatus = query({
  args: { key: vKey },
  handler: async (
    ctx,
    args,
  ): Promise<{
    memories: number;
    conversations: Array<{ channel: string; lastMessageAt: number }>;
    claimed: boolean;
    /** Telegram in particular; the install can be claimed on WhatsApp alone. */
    telegramPaired: boolean;
    ownerName?: string;
    /** What to call the owner: USER.md's "Call them", else their Telegram name. */
    displayName?: string;
    pairingCode?: string;
    pairingExpiresAt?: number;
    telegramConfigured: boolean;
    onboarding: Onboarding;
    /** The Get started checklist in the sidebar; unset on an install that never went through the welcome page. */
    getStarted?: { dismissed: boolean; appConnected: boolean };
    assistantName: string;
    /** Unset until the owner chooses one: the welcome page asks first. */
    defaultEngine?: EngineKind;
  }> => {
    assertDashboardKey(args.key);

    const memories: number = await ctx.runQuery(internal.memories.count, {});
    const conversations = await ctx.runQuery(internal.conversations.list, {});
    const install = await ctx.runQuery(internal.installation.status, {});
    const persona = await readPersona(ctx);
    const telegramToken: string | null = await ctx.runQuery(
      internal.secrets.get,
      { name: "TELEGRAM_BOT_TOKEN" },
    );

    return {
      memories,
      conversations: conversations.map((c) => ({
        channel: c.channel,
        lastMessageAt: c.lastMessageAt,
      })),
      claimed: install.claimed,
      telegramPaired: install.claimed && install.ownerChannel === "telegram",
      ownerName: install.ownerName,
      displayName: callName(persona.user) ?? install.ownerName,
      pairingCode: install.pairingCode,
      pairingExpiresAt: install.pairingExpiresAt,
      telegramConfigured: Boolean(telegramToken),
      onboarding: install.onboarding,
      ...(install.getStarted ? { getStarted: install.getStarted } : {}),
      assistantName: persona.name,
      ...(install.defaultEngine ? { defaultEngine: install.defaultEngine } : {}),
    };
  },
});

// --- Getting to know each other -------------------------------------------

/**
 * Written as the owner's turn but never shown as one: it asks for the first
 * reply in the chat the welcome page lands on (see codex.finalizeTurn).
 */
const GREETING = `
(This is not a message from the owner. They have just finished the welcome
page, where they chose your name and personality and wrote USER.md, which is
at the end of your instructions. This chat is where they land.)

Greet them by what they asked to be called, in your personality, in two or
three short sentences. Show you have read USER.md by picking up one or two
specifics, not by summarising it. Then offer one concrete thing you could do
for them right now, based on what they want help with, or ask the one
question that would help you most. Do not call any tools for this reply.
`.trim();

/** The same, when the owner would rather talk than fill in the welcome page. */
const INTERVIEW = `
(This is not a message from the owner. They opened the welcome page and chose
to get to know each other by chatting instead of filling it in. This chat is
where they land.)

Introduce yourself in one or two sentences, in your personality, and say you
would like to learn a little about them so you can be useful. Then ask about
one thing at a time, and wait for each answer: what to call them, what they
do, what a typical day looks like, the people who matter to them, how they
like replies, and what they most want help with. Keep it light; they can stop
whenever they like. As you learn things, write them into USER.md with
update_user_md, under short headings, and tell them it is there to read and
edit under Profile, About you. Do not call any tools for this first reply.
`.trim();

async function startWelcomeChat(
  ctx: MutationCtx,
  options: { title: string; prompt: string; label: string; createRequestId?: string },
): Promise<Id<"conversations">> {
  const threadId = await createThread(ctx, { userId: "web:dashboard", title: options.title });
  const engine = await defaultEngine(ctx);
  const id = await ctx.db.insert("conversations", {
    channel: WEB_CHANNEL,
    externalId: `session:${threadId}`,
    threadId,
    title: options.title,
    ...(options.createRequestId ? { createRequestId: options.createRequestId } : {}),
    ...(engine ? { engine } : {}),
    access: await defaultAccess(ctx),
    lastMessageAt: Date.now(),
    pendingTurns: 1,
  });
  await ctx.scheduler.runAfter(0, internal.brain.handleTurn, {
    channel: WEB_CHANNEL,
    externalId: `session:${threadId}`,
    text: options.prompt,
    title: options.title,
    hidden: true,
    label: options.label,
  });
  return id;
}

export type PersonaView = Persona & { defaultName: string };

export const getPersona = query({
  args: { key: vKey },
  handler: async (ctx, args): Promise<PersonaView> => {
    assertDashboardKey(args.key);
    return { ...(await readPersona(ctx)), defaultName: DEFAULT_NAME };
  },
});

export const personaHistory = query({
  args: { key: vKey, kind: v.union(v.literal("user"), v.literal("identity")) },
  handler: async (ctx, args): Promise<PersonaVersion[]> => {
    assertDashboardKey(args.key);
    return await ctx.runQuery(internal.persona.history, { kind: args.kind, limit: 50 });
  },
});

/** USER.md from the About you page, saved as the owner types: the same words again change nothing, and a sitting's saves are one version. */
export const saveUserMd = mutation({
  args: { key: vKey, text: v.string(), previous: v.optional(v.string()) },
  returns: v.object({ changed: v.boolean() }),
  handler: async (ctx, args): Promise<{ changed: boolean }> => {
    assertDashboardKey(args.key);
    if (args.previous !== undefined && args.previous !== (await readPersona(ctx)).user) {
      throw new ArgumentError("Your profile has changed. Reopen it before saving.");
    }
    // Only autosaves share a history entry. Explicit saves and clears are separate versions.
    const explicit = args.previous !== undefined;
    return await ctx.runMutation(internal.persona.writeUser, { text: args.text, by: "owner", typing: !explicit, replacePreferences: explicit });
  },
});

/** The assistant's name, its personality or both, saved as typed like USER.md; what is not given stays as it is. */
export const saveIdentity = mutation({
  args: { key: vKey, name: v.optional(v.string()), personality: v.optional(v.string()) },
  returns: v.object({ changed: v.boolean() }),
  handler: async (ctx, args): Promise<{ changed: boolean }> => {
    assertDashboardKey(args.key);
    return await ctx.runMutation(internal.persona.writeIdentity, { name: args.name, personality: args.personality, by: "owner", typing: true });
  },
});

export const restorePersonaVersion = mutation({
  args: { key: vKey, id: v.id("persona") },
  returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => {
    assertDashboardKey(args.key);
    return await ctx.runMutation(internal.persona.restore, { id: args.id });
  },
});

/**
 * The welcome page's last step: save who the assistant is and USER.md, then
 * open the chat it lands on, where the assistant speaks first. Without
 * userMd, the owner chose to chat instead, and the assistant asks.
 */
export const finishOnboarding = mutation({
  args: { key: vKey, requestId: v.optional(v.string()), name: v.string(), personality: v.string(), userMd: v.optional(v.string()), interview: v.optional(v.object({ name: v.boolean(), help: v.boolean() })) },
  returns: v.id("conversations"),
  handler: async (ctx, args): Promise<Id<"conversations">> => {
    assertDashboardKey(args.key);
    const createRequestId = args.requestId ? `onboarding:${args.requestId}` : undefined;
    if (createRequestId) {
      if (args.requestId!.length > 128) throw new Error("Invalid request id.");
      const existing = await ctx.db.query("conversations").withIndex("by_create_request", q => q.eq("createRequestId", createRequestId)).first();
      if (existing) return existing._id;
    }
    await ctx.runMutation(internal.persona.writeIdentity, { name: args.name, personality: args.personality, by: "owner" });
    const userMd = args.userMd?.trim();
    if (userMd) await ctx.runMutation(internal.persona.writeUser, { text: userMd, by: "owner" });
    await ctx.runMutation(internal.installation.setOnboarding, { state: "done" });
    return await startWelcomeChat(ctx, { ...(args.interview
      ? { title: "Getting to know you", prompt: `${INTERVIEW}${alreadySaid(args.interview)}`, label: "Getting to know you" }
      : userMd
      ? { title: "Welcome", prompt: GREETING, label: "Welcome greeting" }
      : { title: "Getting to know you", prompt: INTERVIEW, label: "Getting to know you" }), createRequestId });
  },
});

/**
 * The welcome page's end: what the owner chose for the assistant and wrote about themselves is saved (none of it,
 * when they skipped "Make it yours"), onboarding is done, and the Get started checklist begins. The dashboard
 * opens on a new chat, where the assistant greets them by name; nothing is sent to the assistant here.
 */
export const completeOnboarding = mutation({
  args: { key: vKey, name: v.optional(v.string()), personality: v.optional(v.string()), userMd: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    if (args.name !== undefined || args.personality !== undefined) {
      await ctx.runMutation(internal.persona.writeIdentity, { name: args.name, personality: args.personality, by: "owner" });
    }
    const userMd = args.userMd?.trim();
    if (userMd) await ctx.runMutation(internal.persona.writeUser, { text: userMd, by: "owner" });
    await ctx.runMutation(internal.installation.setOnboarding, { state: "done" });
    await ctx.runMutation(internal.installation.setGetStarted, { begin: true });
    return null;
  },
});

/** The Get started checklist: dismissed from the sidebar, or told an app was connected on the welcome page. */
export const updateGetStarted = mutation({
  args: { key: vKey, dismissed: v.optional(v.boolean()), appConnected: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    await ctx.runMutation(internal.installation.setGetStarted, { dismissed: args.dismissed, appConnected: args.appConnected });
    return null;
  },
});

/** What the short welcome page already asked, so the first chat does not ask it again, and only that. */
function alreadySaid(answered: { name: boolean; help: boolean }): string {
  const known = [answered.name && "what to call them", answered.help && "what they want help with"].filter(Boolean);
  if (!known.length) return "";
  return `\n\n(They have already said ${known.join(" and ")}; it is in USER.md. ${answered.name ? "Greet them by name, and do" : "Do"} not ask ${known.length > 1 ? "those" : "that"} again.)`;
}

/** Not now: the dashboard opens on chat, and About you can start it again. */
export const skipOnboarding = mutation({
  args: { key: vKey },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    await ctx.runMutation(internal.installation.setOnboarding, { state: "skipped" });
    await ctx.runMutation(internal.installation.setGetStarted, { begin: true });
    return null;
  },
});

/** Go through the welcome page again; what it saves becomes the newest version. */
export const redoOnboarding = mutation({
  args: { key: vKey },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    await ctx.runMutation(internal.installation.setOnboarding, { state: "pending" });
    return null;
  },
});

/** Mint a fresh pairing code, for a first claim or to move Assistant to a new chat. */
export const startPairing = mutation({
  args: { key: vKey },
  returns: v.object({ code: v.string(), expiresAt: v.number() }),
  handler: async (ctx, args): Promise<{ code: string; expiresAt: number }> => {
    assertDashboardKey(args.key);
    return await ctx.runMutation(internal.installation.startPairing, {});
  },
});

/** Release ownership. The next correct pairing code claims Assistant again. */
export const unclaim = mutation({
  args: { key: vKey },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    await ctx.runMutation(internal.installation.unclaim, {});
    return null;
  },
});

// --- Work ----------------------------------------------------------------

export type WorkView = {
  tasks: Doc<"tasks">[];
  activeCount: number;
  goals: Doc<"goals">[];
  monitors: Doc<"monitors">[];
};

export const getActiveTaskCount = query({
  args: { key: vKey },
  handler: async (ctx, args): Promise<number> => {
    assertDashboardKey(args.key);
    let count = 0;
    for (const status of ["blocked", "running", "queued"] as const) {
      count += (await ctx.db.query("tasks").withIndex("by_status", (q) => q.eq("status", status)).collect()).length;
    }
    return count;
  },
});

export const getWork = query({
  args: { key: vKey },
  handler: async (ctx, args): Promise<WorkView> => {
    assertDashboardKey(args.key);

    const recent: Doc<"tasks">[] = await ctx.runQuery(internal.work.listTasks, {
      limit: 25,
    });
    const active = (await Promise.all((["blocked", "running", "queued"] as const).map((status) =>
      ctx.db.query("tasks").withIndex("by_status", (q) => q.eq("status", status)).collect()))).flat();
    const activeIds = new Set(active.map((task) => task._id));
    const tasks = [...active.slice(0, 100), ...recent.filter((task) => !activeIds.has(task._id))];
    const goals: Doc<"goals">[] = await ctx.runQuery(internal.work.listGoals, {});
    const monitors: Doc<"monitors">[] = await ctx.runQuery(
      internal.work.listMonitors,
      {},
    );

    return { tasks, activeCount: active.length, goals, monitors };
  },
});

export const toggleMonitor = mutation({
  args: { key: vKey, monitorId: v.string() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    await ctx.runMutation(internal.work.toggleMonitor, {
      monitorId: args.monitorId,
    });
    return null;
  },
});

export const deleteMonitor = mutation({
  args: { key: vKey, monitorId: v.string() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    await ctx.runMutation(internal.work.deleteMonitor, {
      monitorId: args.monitorId,
    });
    return null;
  },
});

/** Set a goal aside from the Board, or bring it back with `archived` false. */
export const archiveGoal = mutation({
  args: { key: vKey, id: v.id("goals"), archived: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    const goal = await ctx.db.get(args.id);
    if (!goal) throw new ArgumentError("That goal is gone. Refresh the Board.");
    await ctx.db.patch(goal._id, { archivedAt: args.archived ? Date.now() : undefined });
    return null;
  },
});

/** A goal made or changed on the Work page. */
export const saveGoal = mutation({
  args: {
    key: vKey,
    id: v.optional(v.id("goals")),
    title: v.string(),
    description: v.optional(v.string()),
    status: v.optional(v.union(v.literal("active"), v.literal("paused"), v.literal("done"))),
    expectedUpdatedAt: v.optional(v.number()),
    milestones: v.array(v.object({ title: v.string(), done: v.boolean() })),
  },
  returns: v.id("goals"),
  handler: async (ctx, args): Promise<Id<"goals">> => {
    assertDashboardKey(args.key);
    const { key: _key, ...goal } = args;
    return await ctx.runMutation(internal.work.saveGoal, goal);
  },
});

/** A page watch made or changed on the Work page, with the checks the agent's watch_page makes. One made here reports to the owner's messaging app. */
export const saveMonitor = mutation({
  args: {
    key: vKey,
    id: v.optional(v.id("monitors")),
    title: v.string(),
    url: v.string(),
    condition: v.union(v.literal("change"), v.literal("contains"), v.literal("price_below")),
    value: v.optional(v.string()),
    intervalMinutes: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    const { key: _key, id, ...watch } = args;
    const url = watch.url.trim();
    if (id) {
      await ctx.runMutation(internal.work.updateMonitor, { id, ...watch, url });
      return null;
    }
    const value = watch.condition === "change" ? undefined : watch.value?.trim();
    const problem = watchProblem({ url, condition: watch.condition, value });
    if (problem) throw new Error(problem);
    await ctx.runMutation(internal.work.createMonitor, { ...watch, url, value, title: watch.title.trim() || new URL(url).hostname });
    return null;
  },
});

export const cancelTask = mutation({
  args: { key: vKey, taskId: v.string() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    // A Stop confirmed after the task finished leaves it as it ended.
    const id = ctx.db.normalizeId("tasks", args.taskId);
    const task = id ? await ctx.db.get(id) : null;
    if (task?.status === "done" || task?.status === "failed") throw new ArgumentError("That task already finished, so there's nothing to stop.");
    await ctx.runMutation(internal.work.updateTask, {
      taskId: args.taskId,
      status: "cancelled",
    });
    return null;
  },
});

/** Run every due monitor now, instead of waiting for the next tick. */
export const checkMonitorsNow = action({
  args: { key: vKey },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    if (await ctx.runQuery(internal.pause.state, {})) throw new Error(PAUSED_ERROR);
    await ctx.runAction(internal.web.checkMonitors, {});
    return null;
  },
});

// --- Needs you -------------------------------------------------------------

/**
 * What is waiting on the owner, other than approvals (approvals.pending): a
 * plan blocked on a question, work that failed, a scheduled job's news or
 * error, and a watch that fired. Each stays until it is dealt with or dismissed.
 */
const deliveryRevision = (...content: unknown[]) => createHash("sha256").update(JSON.stringify(content)).digest("hex");

/** `system`: about Perry's own upkeep (its schedules, its own ideas, the server's scheduler), not the owner's work: shown under health, never counted as news for them. */
export type InboxItem = { revision?: string; system?: true } & (
  | { kind: "delivery"; id: Id<"sent"> | Id<"codexTurns"> | Id<"scheduledFailures"> | Id<"whatsappInbox"> | Id<"whatsappOutbox">; title: string; text: string; at: number; chatId?: Id<"conversations"> }
  /** A worker's or task's report that has not reached the chat that started it, or reached the main chat instead. */
  | { kind: "child-report"; id: Id<"workerEvents"> | Id<"taskHandoffs">; title: string; text: string; at: number; chatId?: Id<"conversations"> }
  | { kind: "question"; id: Id<"tasks">; title: string; text: string; at: number }
  | { kind: "task-failed"; id: Id<"tasks">; title: string; text: string; at: number }
  | { kind: "job-error"; id: Id<"jobs">; title: string; text: string; at: number; chatId?: Id<"conversations"> }
  | { kind: "job-result"; id: Id<"jobs">; title: string; text: string; at: number; chatId: Id<"conversations"> }
  | { kind: "watch"; id: Id<"monitors">; title: string; text: string; at: number; url: string });

/** Redirected: its parent was deleted, so the main chat got it. Otherwise it is held after three failed tries, or being tried again. */
const handoffEscalation = (handoff: Doc<"taskHandoffs">, redirected: boolean) => redirected
  ? handoff.state === "answered" ? "The chat that queued it was deleted, so its report went to your main chat." : "The chat that queued it was deleted; its report is on its way to your main chat."
  : handoff.state === "waiting" ? "Its report could not reach the chat that queued it after three tries. Perry tries again when that chat is next used, or when Perry restarts."
    : "Its report could not reach the chat that queued it after three tries; Perry is trying again.";

export const getInbox = query({
  args: { key: vKey },
  handler: async (ctx, args): Promise<InboxItem[]> => {
    assertDashboardKey(args.key);
    const items: InboxItem[] = [];
    for (const state of ["failed", "uncertain"] as const) {
      const deliveries = await ctx.db.query("sent").withIndex("by_delivery", q => q.eq("deliveryState", state)).order("desc").filter(q => q.and(q.eq(q.field("seenAt"), undefined), q.eq(q.field("batchId"), q.field("_id")))).take(100);
      for (const row of deliveries) {
        if (row.batchId !== row._id) continue;
        items.push({ kind: "delivery", id: row._id, title: `${row.channel === "telegram" ? "Telegram" : row.channel === "whatsapp" ? "WhatsApp" : "Dashboard"} notification ${state === "uncertain" ? "unconfirmed" : "failed"}`, text: `${row.deliveryError ?? "Check the destination before sending again."}\n\nMessage: ${row.deliveryText ?? row.text}`, at: row.reservedAt ?? row.createdAt, revision: deliveryRevision(row.deliveryState, row.deliveryError, row.deliveryText ?? row.text), ...(row.origin ? { chatId: row.origin } : {}) });
      }
    }
    for (const turn of await ctx.db.query("codexTurns").withIndex("by_delivery_error", q => q.gt("deliveryError", "")).filter(q => q.eq(q.field("deliverySeenAt"), undefined)).take(100)) {
      if (!turn.deliverySeenAt && turn.deliveryError) items.push({ kind: "delivery", id: turn._id, title: "WhatsApp reply needs attention", text: turn.deliveryError, at: turn.outgoingQueuedAt ?? turn.createdAt, revision: deliveryRevision(turn.deliveryError), chatId: turn.conversationId });
    }
    for (const row of await ctx.db.query("scheduledFailures").withIndex("by_created").order("desc").filter(q => q.eq(q.field("seenAt"), undefined)).take(100)) {
      if (!row.seenAt) items.push({ kind: "delivery", id: row._id, title: `Scheduled work ${row.state}`, text: row.state === "failed" ? `${row.functionName} (${row.scheduleId}) stopped with an error. Inspect the server log before retrying.` : `${row.functionName} (${row.scheduleId}). Inspect the existing task and server log before retrying; an uncertain action may already have happened.`, at: row.createdAt, revision: deliveryRevision(row.state, row.functionName, row.scheduleId), system: true });
    }
    for (const row of await ctx.db.query("whatsappInbox").withIndex("by_state", q => q.eq("state", "failed")).order("desc").filter(q => q.eq(q.field("seenAt"), undefined)).take(100)) {
      if (!row.seenAt) items.push({ kind: "delivery", id: row._id, title: "WhatsApp input could not be accepted", text: row.error ?? "Intake failed after five attempts. Resend this message after checking the connection.", at: row.createdAt, revision: deliveryRevision(row.state, row.error) });
    }
    for (const state of ["failed", "uncertain"] as const) for (const row of await ctx.db.query("whatsappOutbox").withIndex("by_state", q => q.eq("state", state)).order("desc").filter(q => q.and(q.or(q.eq(q.field("kind"), "text"), q.eq(q.field("kind"), "file")), q.eq(q.field("turnId"), undefined), q.eq(q.field("progressTurnId"), undefined), q.eq(q.field("notificationId"), undefined), q.eq(q.field("seenAt"), undefined))).take(100)) {
      if ((row.kind === "text" || row.kind === "file") && !row.turnId && !row.notificationId && !row.seenAt) items.push({ kind: "delivery", id: row._id, title: `WhatsApp send ${state}`, text: row.error ?? "Check WhatsApp before sending again.", at: row.createdAt, revision: deliveryRevision(row.state, row.error, row.text, row.file) });
    }
    // A child's report that has not reached the chat that started it, or reached the main chat because that one is gone.
    for (const event of await ctx.db.query("workerEvents").withIndex("by_escalated", q => q.gt("escalatedAt", 0)).order("desc").filter(q => q.eq(q.field("seenAt"), undefined)).take(50)) {
      if (event.escalatedAt && !event.seenAt) items.push({ kind: "child-report", id: event._id, title: event.label ?? `Worker: ${event.name}`, text: event.escalation ?? "Its report has not reached its chat yet.",
        at: event.escalatedAt, revision: deliveryRevision(event.escalatedAt, event.escalation), ...(event.conversationId ?? event.origin ? { chatId: (event.conversationId ?? event.origin)! } : {}) });
    }
    for (const handoff of await ctx.db.query("taskHandoffs").withIndex("by_escalated", q => q.gt("escalatedAt", 0)).order("desc")
      .filter(q => q.and(q.eq(q.field("seenAt"), undefined), q.neq(q.field("state"), "superseded"))).take(50)) {
      const task = await ctx.db.get(handoff.taskId);
      const redirected = task?.origin !== undefined && task.origin !== handoff.conversationId;
      if (handoff.escalatedAt && !handoff.seenAt) items.push({ kind: "child-report", id: handoff._id, title: handoff.label, text: handoffEscalation(handoff, redirected),
        at: handoff.escalatedAt, revision: deliveryRevision(handoff.escalatedAt, handoff.state), chatId: handoff.conversationId });
    }
    for (const task of await ctx.db.query("tasks").withIndex("by_status", (q) => q.eq("status", "blocked")).collect()) {
      if (task.question && (task.decision?.snoozedUntil ?? 0) <= Date.now()) items.push({ kind: "question", id: task._id, title: task.title, text: task.question, at: task.updatedAt });
    }
    for (const task of await ctx.db.query("tasks").withIndex("by_status", (q) => q.eq("status", "failed")).collect()) {
      if ((task.seenAt ?? 0) < task.updatedAt) items.push({ kind: "task-failed", id: task._id, title: task.title, text: task.error ?? "It stopped without saying why.", at: task.updatedAt, ...(task.initiative && !task.goalId ? { system: true as const } : {}) });
    }
    for (const job of await ctx.db.query("jobs").collect()) {
      const ranAt = job.lastRunAt ?? 0;
      if (job.lastError && (job.seenAt ?? 0) < ranAt) {
        items.push({ kind: "job-error", id: job._id, title: job.name, text: job.lastError, at: ranAt, chatId: job.conversationId, ...(job.builtin ? { system: true as const } : {}) });
        continue;
      }
      const chat = job.conversationId ? await ctx.db.get(job.conversationId) : null;
      if (chat && job.lastResult && isUnseen(chat, job)) {
        items.push({ kind: "job-result", id: job._id, title: job.name, text: job.lastResult, at: chat.lastMessageAt, chatId: chat._id });
      }
    }
    for (const monitor of await ctx.db.query("monitors").collect()) {
      if (monitor.firedAt && (monitor.seenAt ?? 0) < monitor.firedAt) {
        items.push({ kind: "watch", id: monitor._id, title: monitor.title, text: monitor.lastObservation ?? "Its condition was met.", at: monitor.firedAt, url: monitor.url });
      }
    }
    return items.sort((a, b) => b.at - a.at);
  },
});

/** Dismiss items from Needs you. A question is answered in chat, not dismissed. */
export const dismissInbox = mutation({
  args: {
    key: vKey,
    items: v.array(v.object({
      kind: v.union(v.literal("task-failed"), v.literal("job-error"), v.literal("job-result"), v.literal("watch"), v.literal("delivery"), v.literal("child-report")),
      id: v.string(),
      /** The event actually displayed, so an old acknowledgment cannot clear newer news. */
      at: v.optional(v.number()),
      /** Omitted by older clients; current clients acknowledge the exact warning content. */
      revision: v.optional(v.string()),
    })),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const now = Date.now();
    for (const item of args.items) {
      if (item.kind === "delivery") {
        const id = ctx.db.normalizeId("sent", item.id);
        const row = id ? await ctx.db.get(id) : null;
        if (row && (item.at === undefined || item.at === (row.reservedAt ?? row.createdAt))
          && (item.revision === undefined || item.revision === deliveryRevision(row.deliveryState, row.deliveryError, row.deliveryText ?? row.text))) await ctx.db.patch(row._id, { seenAt: item.at ?? now });
        for (const table of ["scheduledFailures", "whatsappInbox", "whatsappOutbox"] as const) {
          const sourceId = ctx.db.normalizeId(table, item.id);
          const source = sourceId ? await ctx.db.get(sourceId) : null;
          if (!source) continue;
          const revision = "scheduleId" in source ? deliveryRevision(source.state, source.functionName, source.scheduleId)
            : "remote" in source ? deliveryRevision(source.state, source.error)
              : deliveryRevision(source.state, source.error, source.text, source.file);
          if ((item.at === undefined || item.at === source.createdAt) && (item.revision === undefined || item.revision === revision)) await ctx.db.patch(source._id, { seenAt: item.at ?? now });
        }
      } else if (item.kind === "child-report") {
        const eventId = ctx.db.normalizeId("workerEvents", item.id);
        const event = eventId ? await ctx.db.get(eventId) : null;
        if (event?.escalatedAt && (item.at === undefined || item.at === event.escalatedAt)
          && (item.revision === undefined || item.revision === deliveryRevision(event.escalatedAt, event.escalation))) await ctx.db.patch(event._id, { seenAt: now });
        const handoffId = ctx.db.normalizeId("taskHandoffs", item.id);
        const handoff = handoffId ? await ctx.db.get(handoffId) : null;
        if (handoff?.escalatedAt && (item.at === undefined || item.at === handoff.escalatedAt)
          && (item.revision === undefined || item.revision === deliveryRevision(handoff.escalatedAt, handoff.state))) await ctx.db.patch(handoff._id, { seenAt: now });
      }
      if (item.kind === "delivery") {
        const turnId = ctx.db.normalizeId("codexTurns", item.id);
        const turn = turnId ? await ctx.db.get(turnId) : null;
        if (turn && (item.at === undefined || item.at === (turn.outgoingQueuedAt ?? turn.createdAt))
          && (item.revision === undefined || item.revision === deliveryRevision(turn.deliveryError))) await ctx.db.patch(turn._id, { deliverySeenAt: item.at ?? now });
      } else if (item.kind === "task-failed") {
        const id = ctx.db.normalizeId("tasks", item.id);
        const task = id ? await ctx.db.get(id) : null;
        if (task && (item.at === undefined || task.status === "failed" && task.updatedAt === item.at)) await ctx.db.patch(task._id, { seenAt: item.at ?? now });
      } else if (item.kind === "watch") {
        const id = ctx.db.normalizeId("monitors", item.id);
        const monitor = id ? await ctx.db.get(id) : null;
        if (monitor && (item.at === undefined || monitor.firedAt === item.at)) await ctx.db.patch(monitor._id, { seenAt: item.at ?? now });
      } else {
        const id = ctx.db.normalizeId("jobs", item.id);
        const job = id ? await ctx.db.get(id) : null;
        if (!job) continue;
        if (item.kind === "job-error") {
          if (item.at === undefined || job.lastError && job.lastRunAt === item.at) await ctx.db.patch(job._id, { seenAt: item.at ?? now });
        } else if (job.conversationId) {
          const chat = await ctx.db.get(job.conversationId);
          if (chat && (item.at === undefined || job.lastResult && !job.lastError && chat.lastMessageAt === item.at)) await ctx.db.patch(chat._id, { seenAt: item.at ?? now });
        }
      }
    }
    return null;
  },
});

// --- Compute -------------------------------------------------------------

export type ComputeView = {
  /** Approval requests go to Telegram only when the owner is there and has not turned it off. */
  telegramApprovals: { ownerOnTelegram: boolean; enabled: boolean };
  runners: Array<{
    id: string;
    name: string;
    platform?: string;
    workdir?: string;
    policy: Policy;
    online: boolean;
    lastSeenAt?: number;
    revoked: boolean;
  }>;
};

export const getCompute = query({
  args: { key: vKey },
  handler: async (ctx, args): Promise<ComputeView> => {
    assertDashboardKey(args.key);

    const install = await ctx.runQuery(internal.installation.get, {});
    const runners: Doc<"runners">[] = await ctx.runQuery(
      internal.runner.listRunners,
      {},
    );

    const cutoff = Date.now() - 90_000;

    return {
      telegramApprovals: {
        ownerOnTelegram: Boolean(install?.claimedAt) && install?.ownerChannel === "telegram",
        enabled: install?.telegramApprovals !== false,
      },
      runners: runners.map((r) => ({
        id: r._id,
        name: r.name,
        platform: r.platform,
        workdir: r.workdir,
        policy: policyOf(r),
        online: !r.revoked && (r.lastSeenAt ?? 0) > cutoff,
        lastSeenAt: r.lastSeenAt,
        revoked: r.revoked,
      })),
    };
  },
});

/** What a runner does before acting: ask the owner, have Codex review first, or trust it. */
export const setRunnerPolicy = mutation({
  args: { key: vKey, runnerId: v.string(), policy: vPolicy },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    await ctx.runMutation(internal.runner.setPolicy, { runnerId: args.runnerId, policy: args.policy });
    return null;
  },
});

export const setTelegramApprovals = mutation({
  args: { key: vKey, enabled: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    await ctx.runMutation(internal.installation.setTelegramApprovals, { enabled: args.enabled });
    return null;
  },
});

/** Cut a machine loose. The runner's next call fails and it stops getting work. */
export const revokeRunner = mutation({
  args: { key: vKey, runnerId: v.string() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    await ctx.runMutation(internal.runner.revokeRunner, {
      runnerId: args.runnerId,
    });
    return null;
  },
});

// --- Connected accounts --------------------------------------------------

export const getInternetStatus = action({
  args: { key: vKey, recheck: v.optional(v.boolean()) },
  handler: async (ctx, args): Promise<ReturnType<typeof diagnostics>> => {
    assertDashboardKey(args.key);
    if (args.recheck) recheckInternetConnections();
    const configured = Boolean(await ctx.runQuery(internal.secrets.get, { name: "COMPOSIO_API_KEY" }));
    return diagnostics(configured, Boolean(findBrowser()));
  },
});

export const getConnectors = action({
  args: { key: vKey },
  handler: async (
    ctx,
    args,
  ): Promise<{
    configured: boolean;
    connectors: Array<{
      slug: string;
      name: string;
      connected: boolean;
      status?: string;
      needsAuth: boolean;
    }>;
    error?: string;
  }> => {
    assertDashboardKey(args.key);
    return await ctx.runAction(internal.composio.connectors, {});
  },
});

/** Each connection, with the account it is signed in to. */
export const getConnectedAccounts = action({
  args: { key: vKey },
  handler: async (ctx, args): Promise<{ configured: boolean; accounts: ConnectedAccount[]; error?: string }> => {
    assertDashboardKey(args.key);
    return await ctx.runAction(internal.composio.accounts, {});
  },
});

/** Every app that can be connected, for Apps & skills → Connectors to search. */
export const getCatalog = action({
  args: { key: vKey },
  handler: async (ctx, args): Promise<{ apps: CatalogApp[]; error?: string }> => {
    assertDashboardKey(args.key);
    return await ctx.runAction(internal.composio.catalog, {});
  },
});

export const disconnectAccount = action({
  args: { key: vKey, accountId: v.string() },
  handler: async (ctx, args): Promise<{ error?: string }> => {
    assertDashboardKey(args.key);
    return await ctx.runAction(internal.composio.disconnect, { accountId: args.accountId });
  },
});

/** Returns a URL for the owner to open and finish OAuth in their browser. */
export const connectToolkit = action({
  args: { key: vKey, toolkit: v.string(), callbackUrl: v.optional(v.string()), accountId: v.optional(v.string()) },
  handler: async (
    ctx,
    args,
  ): Promise<{ redirectUrl?: string; status?: string; error?: string }> => {
    assertDashboardKey(args.key);
    return await ctx.runAction(internal.composio.authorize, {
      toolkit: args.toolkit,
      callbackUrl: args.callbackUrl,
      accountId: args.accountId,
    });
  },
});

/** Non-OAuth ways to connect a toolkit, for the "use your own token" option next to Connect. */
export const getTokenAuthOptions = action({
  args: { key: vKey, toolkit: v.string() },
  handler: async (ctx, args): Promise<{ options: TokenAuthOption[]; error?: string }> => {
    assertDashboardKey(args.key);
    return await ctx.runAction(internal.composio.tokenAuthOptions, { toolkit: args.toolkit });
  },
});

/** Connects a toolkit with a pasted token instead of OAuth. */
export const connectToolkitWithToken = action({
  args: { key: vKey, toolkit: v.string(), mode: v.string(), credentials: v.record(v.string(), v.string()) },
  handler: async (ctx, args): Promise<{ status?: string; error?: string }> => {
    assertDashboardKey(args.key);
    return await ctx.runAction(internal.composio.connectWithToken, {
      toolkit: args.toolkit,
      mode: args.mode,
      credentials: args.credentials,
    });
  },
});

// --- Keys ----------------------------------------------------------------

export type SecretView = {
  name: string;
  label: string;
  hint: string;
  set: boolean;
  source: "dashboard" | "environment" | "none";
  preview?: string;
  updatedAt?: number;
};

/**
 * Never returns a key, only whether one exists, where it came from, and its
 * last four characters. Enough to tell two keys apart, not enough to use one.
 */
export const getKeys = query({
  args: { key: vKey },
  handler: async (ctx, args): Promise<SecretView[]> => {
    assertDashboardKey(args.key);
    return await ctx.runQuery(internal.secrets.status, {});
  },
});

export const setKey = mutation({
  args: { key: vKey, name: v.string(), value: v.string() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    await ctx.runMutation(internal.secrets.set, {
      name: args.name,
      value: args.value,
    });
    return null;
  },
});

export const clearKey = mutation({
  args: { key: vKey, name: v.string() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    await ctx.runMutation(internal.secrets.clear, { name: args.name });
    return null;
  },
});

/** The owner's saved logins and secrets, without their values. See vault.ts. */
export const getVault = query({
  args: { key: vKey },
  handler: async (ctx, args): Promise<VaultEntry[]> => {
    assertDashboardKey(args.key);
    return await ctx.runQuery(internal.vault.list, {});
  },
});

/** Add a login, or replace the one with the same name and username. */
export const saveToVault = mutation({
  args: { key: vKey, label: v.string(), url: v.optional(v.string()), username: v.optional(v.string()), value: v.string(), note: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { key, ...entry }): Promise<null> => {
    assertDashboardKey(key);
    await ctx.runMutation(internal.vault.save, { ...entry, by: "owner" });
    return null;
  },
});

export const removeFromVault = mutation({
  args: { key: vKey, id: v.string() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    await ctx.runMutation(internal.vault.remove, { id: args.id });
    return null;
  },
});

/**
 * Whether the saved bot token works. Perry polls Telegram with it on its own
 * (server/telegram.ts), so there is nothing to register; this only asks
 * Telegram who the bot is, so a wrong token shows up here and not as silence.
 */
export const checkBot = action({
  args: { key: vKey },
  handler: async (ctx, args): Promise<{ ok: boolean; bot?: string; error?: string }> => {
    assertDashboardKey(args.key);
    const token: string | null = await ctx.runQuery(internal.secrets.get, { name: "TELEGRAM_BOT_TOKEN" });
    if (!token) return { ok: false, error: "No bot token set." };
    try {
      const me = await fetch(`${(process.env.TELEGRAM_API_BASE || "https://api.telegram.org").replace(/\/+$/, "")}/bot${token}/getMe`)
        .then((r) => r.json() as Promise<{ ok?: boolean; description?: string; result?: { username?: string } }>);
      return me.ok ? { ok: true, bot: me.result?.username } : { ok: false, error: me.description ?? "Telegram refused the token." };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
});
