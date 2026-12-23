"use client";

import { randomUUID } from "@/lib/uuid";

import { AgentStatus, agentsForWork, OpenAgent } from "./agents";
import { TurnError } from "./turn-error";
import { NativeQuestions } from "./questions";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import {
  ActivityIcon, ArrowDownIcon, ArrowUpLeftIcon, BotIcon, CopyIcon, FilePlusIcon, FolderIcon, GitBranchIcon, MoreHorizontalIcon, PencilIcon, PinIcon, PinOffIcon,
  SquarePenIcon, Trash2Icon,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { useAction, useConnection, useMutation, useOptionalQuery, usePaginatedQuery, useQuery, useConvex } from "@/client/react";
import { BackendError, WriteOutcomeUnknownError } from "@/client/backend";
import { loadOutbox, removeOutboxJob, saveOutboxJob, writeDraft, type OutboxJob } from "./chat-store";
import { useFileDrafts } from "./use-file-drafts";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ChatAgent } from "@/convex/dashboard";
import type { Artifact } from "@/convex/interactive";
import {
  ACCESS_HINTS, ACCESS_LABELS, ACCESSES, chatModel, currentModel, describeAccess, describeEfforts, describeModels, effortUnused, findModel,
  modelKey, parseAccessCommand, parseModelCommand, parseModelKey, parseThinkCommand, pickAccess, pickEffort, pickModel, typingSkill, type Access,
} from "@/convex/lib/commands";
import { ENGINE_LABELS, type EngineKind } from "@/convex/lib/engines";
import { noteHref } from "@/convex/lib/notes";
import { describeUsage, limitWarning } from "@/convex/lib/usage";
import { copyText, errorText } from "@/lib/format";
import { visibleInterval } from "@/lib/visible-interval";
import type { VoiceSend } from "@/lib/voice-steer";
import { cn } from "@/lib/utils";
import { ACTIVE_CHAT, useSession } from "@/lib/session";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { Skeleton } from "@/components/ui/skeleton";
import { LiveApproval } from "../approval-card";
import { DeleteDialog, RenameDialog } from "../app-sidebar";
import { useChatSummary } from "../chat-list";
import { APPS, ChannelIcon, EmptyState, TopBar } from "../common";
import { PersonAvatar } from "../person-avatar";
import { MoveToProject, NewProjectDialog } from "../projects";
import { useSkills } from "../screens/skills";
import { StatusIndicator } from "../status-indicator";
import { ProviderIcon } from "../provider-icon";
import { PlanChecklist } from "./plan";
import { PAUSED_TOAST, usePause } from "../pause";
import { AttachmentList, type Attachment } from "./attachments";
import { ComposerStatus } from "./composer-status";
import { NewsLine } from "../news";
import { ComposerDraft, type ComposerHandle, type DraftHandle, Composer, ComposerNote, MAX_BYTES, MAX_FILES, levelName, type Suggestion } from "./composer";
import { InteractiveAnswer } from "./interactive-answer";
import { ChatFiles, warmMarkdown } from "./markdown";
import { MessageEditor, type MessageEdit } from "./message-editor";
import { MessageRow, PendingRow, ReplyInProgress, ReplyRow, type ChatMessage } from "./message";
import { Interrupted, LANDING_MS, pairWork, RunSteps, SLOT_NOTICE_MS, WorkSummary, type Turn } from "./work";
import { NowAction, ThreadNow, type NowLine } from "./thread-now";
import { UpNext, type UpNextItem } from "./up-next";
import { ClockIcon, Minimize2Icon, UnplugIcon } from "lucide-react";

import { useChatDeadline, useChatEvent, useStableRecords } from "./render-isolation";
import { leftInHistory, useChatScroll } from "./use-chat-scroll";
import { TimelineMinimap } from "./timeline-minimap";

import { ChatPanel, ChatPanelToggle, useChatPanel } from "./panel/chat-panel";
import { ChatAnnouncer } from "../chat-announcer";
import { citedMessage, SelectionCite } from "./citations";
import { SettleButton, SettledNotice } from "../settle";
import { useUpdateRestarting } from "../update-run";

/** Only a task's own chat needs it, so it loads with one (it brings the Board's answers and forms). */
const TaskBar = dynamic(() => import("../task-bar").then((module) => module.TaskBar), { ssr: false });

const PerryLive = dynamic(() => import("./perry-live"), { ssr: false });

const messageKey = (message: ChatMessage) => message.id;
const agentKey = (agent: ChatAgent) => agent.id;
const NO_AGENTS: ChatAgent[] = [];
const workKey = (work: Turn) => work.runId;
/** A message's stages before its computer has taken it. */
const UNCLAIMED: ReadonlySet<NonNullable<ChatMessage["delivery"]>["stage"]> = new Set(["uploading", "sending", "preparing", "transcribing", "queued"]);

type ChatId = Id<"conversations">;
/**
 * A message shown immediately, until the server lists it in preparation or history.
 * `queued`: sent with Queue, so it waits under Up next, not in the conversation.
 */
type Pending = { id: ChatId | null; scope: string; requestId: string; correlated?: true; text: string; attachments: Attachment[]; baselineCount: number; duringReply: boolean; queued?: boolean; delivery: NonNullable<ChatMessage["delivery"]>;
  /** When it was sent, which the reply's working time counts from. */
  createdAt: number;
  /** Not sent: why, and whether it goes again by itself once Perry is reachable. */
  failed?: { error: string; retryable: boolean } };
/** A queued message being edited in the composer, and the draft the composer had before, given back after. */
type QueueEdit = { id: Id<"codexTurns">; conversationId: ChatId; stash: string };

/** No files yet, the same list each time so the replies do not draw again for nothing. */
const NO_FILES: ReadonlyArray<{ path: string; url: string }> = [];

/** Message rows mounted while the reader is at the end; "Load earlier messages" adds MOUNT_STEP, and the end takes them away again. */
const MOUNTED_ROWS = 150;
const MOUNT_STEP = 50;
/**
 * Never more rows than this, however far back the reader goes: past it, the newest rows wait below the window (no DOM,
 * no render) and come back as the reader scrolls down to them. Without it a 2,000-message chat read from the top kept
 * 2,000 rows (430,000 DOM nodes, 300 MB of heap), and every frame of scrolling paid for them (artifacts/t3-speed).
 */
const MAX_MOUNTED = 250;
/** How far below the window the reader is when the newer rows start mounting, so scrolling down never meets the edge. */
const NEWER_MARGIN_PX = 1500;
/**
 * Rows drawn as a chat opens: about a screen of its end, so it shows at once. The earlier ones of its window follow a
 * few at a time, each after a paint, rather than in one long freeze (50 replies of tables and code took a quarter second).
 */
const FIRST_ROWS = 10;
const FILL_STEP = 10;
/**
 * Rows mounted in one frame, above the window ("Load earlier messages", a page that arrives) or below it (scrolling
 * down): as many as hold about this many characters, one at least. Mounting rows of code and tables is the longest
 * frame there; 25 or 50 rows at once were frames of 100 to 450 ms (artifacts/t3-speed).
 */
const STEP_CHARS = 1_500;
/** Rows nearest the window on either side, parsed and highlighted ahead while the page is idle (warmMarkdown). */
const WARM_ROWS = 40;

/** A row with few words still costs its box, its actions and any pictures: it counts as this many characters at least. */
const ROW_CHARS = 200;

/** How many rows from `from`, going by `by` (1 down the chat, -1 up it) and short of `to`, make one step. */
function stepRows(rows: ReadonlyArray<{ text: string }>, from: number, to: number, by: 1 | -1) {
  let count = 0;
  for (let index = from, chars = 0; index !== to && (count === 0 || chars < STEP_CHARS); index += by, count++) chars += Math.max(ROW_CHARS, rows[index]!.text.length);
  return count;
}
/** For a brand-new owner, with nothing of theirs yet to suggest from (convex/suggestions.ts). */
const STARTERS = [
  "Plan my day tomorrow",
  "Remind me to call Mum on Sunday",
  "Take notes in my next meeting",
];
const SUGGESTION_REFRESH_MS = 5 * 60_000;

const COMMANDS = [
  { command: "/model", hint: "List the models, or /model <name> to switch this chat" },
  { command: "/think", hint: "List the thinking levels, or /think <level>" },
  { command: "/access", hint: "Ask, Auto or Full access: whether it asks before acting" },
  { command: "/usage", hint: "How much of this chat's model plan is used, and what is left" },
  { command: "/stop", hint: "Stop the reply being written" },
  { command: "/pause", hint: "Pause Perry: stop everything, start nothing new" },
  { command: "/resume", hint: "Start Perry again" },
  { command: "/compact", hint: "Shrink what Perry carries of this chat; the messages stay" },
  { command: "/reset", hint: "Save this chat to memory, then start it afresh" },
  { command: "/note", hint: "/note <words> adds them to your Inbox note; alone, saves the last reply as a note" },
];

function greeting(name?: string) {
  const hour = new Date().getHours();
  const part = hour < 5 ? "Up late" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  return name ? `${part}, ${name}` : part;
}

/** Keep the file on this machine, through the local media server. */
async function store(file: File, uploadId?: string, signal?: AbortSignal): Promise<{ localPath: string }> {
  const local = await fetch("/api/media", { method: "POST", headers: { "x-file-name": encodeURIComponent(file.name), ...(uploadId ? { "x-upload-id": uploadId } : {}) }, body: file, signal });
  if (local.ok) return { localPath: (await local.json() as { path: string }).path };
  // The status goes with it, so a refusal (too large, not allowed) is not sent again by itself, and a busy server is.
  throw new BackendError((await local.json().catch(() => null) as { error?: string } | null)?.error ?? `Could not save ${file.name}.`, local.status);
}

/**
 * The chat shown somewhere other than its own page, beside what it is about (a meeting's side panel): the same screen
 * and composer, with the page's top bar, address and side panel left to the page. The chat is the one named by
 * `requestId` (made with the first message, the first of which `brief` may wrap) and `shape` is what a message says
 * when shown, so the wrapping and any links the page adds are not the owner's to read.
 */
export type ChatEmbed = {
  chatId: ChatId | null;
  requestId: string;
  /** What the first message of the chat is sent as. */
  brief: (text: string) => string;
  /** A message as shown. */
  shape: (role: "user" | "assistant", text: string) => string;
  onCreated: (id: ChatId) => void;
  onClickCapture?: (event: MouseEvent) => void;
  header: ReactNode;
  /** What the empty chat says. */
  empty: ReactNode;
};
const NO_PARAMS = new URLSearchParams();

export function ChatScreen({ embed }: { embed?: ChatEmbed } = {}) {
  const { dashboardKey } = useSession();
  const router = useRouter();
  const params = useParams<{ id?: string }>()!;
  const paramId = (embed ? embed.chatId : (params.id ?? null)) as ChatId | null;
  const routeSearch = useSearchParams()!;
  const search = embed ? NO_PARAMS : routeSearch;
  // The welcome page ends here with ?first=1: the first dashboard, whose starters arrive in a wave. The address is left clean.
  const [first] = useState(() => search.get("first") === "1");
  useEffect(() => { if (first) window.history.replaceState(window.history.state, "", window.location.pathname); }, [first]);
  const draftScope = paramId ?? (embed ? `new:${embed.requestId}` : `new:${search.get("project") ?? ""}`);
  // Which chat's composer is showing, for a send that settles after the owner moved on.
  const draftScopeNow = useRef(draftScope);
  useLayoutEffect(() => { draftScopeNow.current = draftScope; }, [draftScope]);
  const selectedId = paramId;
  const inProject = paramId ? null : search.get("project");
  const newIn = useQuery(api.projects.get, inProject ? { key: dashboardKey, id: inProject } : "skip");
  // The panel beside the chat (panel/chat-panel.tsx): open or not, its tabs and its width, kept per chat.
  const panel = useChatPanel(selectedId ?? "new");
  const openAgent = useChatEvent(panel.openAgent);

  const status = useQuery(api.dashboard.getStatus, { key: dashboardKey });
  // A blink of the connection is nothing; a few seconds out of reach is worth saying.
  const connection = useConnection();
  const updating = useUpdateRestarting();
  // When it was last in touch, said with "Offline": what is on screen is what Perry had then.
  const [offline, setOffline] = useState<number | null>(null);
  useEffect(() => {
    if (connection === "connected") { setOffline(null); return; }
    const lost = Date.now();
    const timer = window.setTimeout(() => setOffline(lost), 4_000);
    return () => window.clearTimeout(timer);
  }, [connection]);
  const assistant = status?.assistantName ?? "Perry";
  // Its own row and its parent's, not the whole list: a change to another chat re-renders nothing here (chat-list.ts).
  const summary = useChatSummary(selectedId) ?? undefined;
  const parent = useChatSummary(summary?.parentConversationId) ?? undefined;
  const chat = useQuery(api.dashboard.getChat, selectedId ? { key: dashboardKey, id: selectedId } : "skip");
  // A chat in the chat list is there, and the list says whether it is someone else's: its details are asked for beside
  // getChat rather than one round trip after it. One the list doesn't have (yet) waits for getChat, which says whether
  // it is there at all; one gone since, once getChat says so, stops asking.
  const known = chat !== undefined ? chat : summary;
  const chatArgs = selectedId && known ? { key: dashboardKey, id: selectedId } : "skip";
  const agentQuery = useOptionalQuery(api.dashboard.getChatAgents, chatArgs);
  const agents = useStableRecords(agentQuery.value ?? NO_AGENTS, agentKey);
  const ownerChatReady = Boolean(known && !known.contact);
  const { results: newest, status: messageStatus, loadMore, trimTo } = usePaginatedQuery(
    api.dashboard.getChatMessages,
    selectedId ? { key: dashboardKey, id: selectedId } : "skip",
    { initialNumItems: 50 },
  );
  const stableMessages = useStableRecords(newest, messageKey);
  // What is saved comes first: a turn's messages are saved as it ends, so a message queued while it ran is older than
  // them by the clock and would otherwise sit above the very reply it waited for.
  const shapedMessages = useMemo(() => embed ? stableMessages.map((message) => message.role === "user" || message.role === "assistant" ? { ...message, text: embed.shape(message.role, message.text) } : message) : stableMessages, [stableMessages, embed?.shape]);
  const messages = useMemo(() => [...shapedMessages].sort((a, b) => Number(Boolean(a.pending)) - Number(Boolean(b.pending)) || a.createdAt - b.createdAt), [shapedMessages]);
  const approvals = useQuery(api.approvals.pending, { key: dashboardKey });
  const limitQuery = useOptionalQuery(api.usage.limits, selectedId && !ownerChatReady ? "skip" : {
    key: dashboardKey, ...(selectedId ? { conversationId: selectedId } : newIn ? { projectId: newIn.id } : {}),
  });
  const planLimits = limitQuery.value;
  // The chat's runs without their steps: a fold reads its steps when it is open, the reply running its newest one.
  const runQuery = useOptionalQuery(api.dashboard.getChatRuns, chatArgs);
  const answerQuery = useOptionalQuery(api.interactive.list, selectedId && ownerChatReady ? { key: dashboardKey, conversationId: selectedId } : "skip");
  const workQuery = runQuery.value;
  // The newest running reply that used Perry's browser; read from the end, with nothing copied, as the chat re-renders often.
  let browserRun: string | undefined;
  for (let index = (workQuery?.length ?? 0) - 1; index >= 0 && !browserRun; index--) if (workQuery![index].status === "running" && workQuery![index].browser) browserRun = workQuery![index].runId;
  const artifacts = answerQuery.value;
  // Sent and next in line, but not taken by its computer: held in Perry's queue while every slot is busy (its run is
  // listed as running from the moment it was sent, so the runs cannot tell). Said as "Waiting for a free slot" once it
  // has waited long enough to notice; the working time then counts from when its turn starts (workingSince).
  const queuedSince = chat?.isRunning
    ? messages.find((message) => message.role === "user" && message.pending && message.delivery?.stage === "queued" && (!message.queued || message.queued.now))?.createdAt
    : undefined;
  const deadlineRevision = useChatDeadline([
    queuedSince === undefined ? undefined : queuedSince + SLOT_NOTICE_MS,
    ...(approvals ?? []).filter((item) => item.chat?.id === selectedId).map((item) => item.expiresAt),
    ...(workQuery ?? []).filter((run) => run.status === "ok" && run.finishedAt !== undefined).map((run) => run.finishedAt! + LANDING_MS),
    ...(planLimits?.engines.flatMap((item) => item.usage?.limits?.windows.map((window) => window.resetsAt) ?? []) ?? []),
  ]);
  const now = Date.now();
  const here = (approvals ?? []).filter((item) => item.chat?.id === selectedId && item.expiresAt > now);
  const waitingForSlot = queuedSince !== undefined && now - queuedSince >= SLOT_NOTICE_MS;
  // The moment a slot freed for this chat, seen here: the chat list's working time can still date from the send for
  // a moment after, and the time shown never counts the wait.
  const [slot, setSlot] = useState<{ id: string | null; waiting: boolean; freedAt?: number }>({ id: selectedId, waiting: false });
  if (slot.id !== selectedId || slot.waiting !== waitingForSlot) {
    setSlot({ id: selectedId, waiting: waitingForSlot, freedAt: slot.id === selectedId && slot.waiting && !waitingForSlot ? now : slot.id === selectedId ? slot.freedAt : undefined });
  }
  const workingSince = summary?.workingSince === undefined ? undefined : Math.max(summary.workingSince, slot.freedAt ?? 0);

  const createChat = useMutation(api.dashboard.createChat);
  const sendChat = useMutation(api.dashboard.sendChat);
  const backendClient = useConvex();
  /** Messages not confirmed sent yet, by request id (chat-store.ts keeps them on disk too); each leaves once listed or discarded. */
  const outbox = useRef(new Map<string, OutboxJob>());
  const newChatRequest = useRef(new Map<string, string>());
  const { setPaused, paused } = usePause();
  // The first send replaces /chat with its new id. Only that transition keeps voice mode active.
  const [voiceSession, setVoiceSession] = useState<{ scope: string; created?: string; typing?: boolean } | null>(null);
  // A quiet event stream reconnects routinely. Hold new turns until connected and end voice only on sustained outages.
  // A meeting's query can publish its first chat id before createChat resolves. Its request id
  // identifies that particular meeting even while the draft scope changes.
  const openingMeeting = embed?.chatId && voiceSession?.scope === `new:${embed.requestId}`;
  const live = voiceSession && !paused && offline === null &&
    (voiceSession.scope === draftScope || voiceSession.created === draftScope || !!openingMeeting);
  if (voiceSession && !live) setVoiceSession(null);
  else if (live && voiceSession.scope !== draftScope) setVoiceSession({ scope: draftScope, typing: voiceSession.typing });
  const stopChat = useMutation(api.dashboard.stopChat);
  const voiceControl = useMutation(api.screen.voice);
  const compactChat = useAction(api.dashboard.compactChat);
  const registerAttachment = useMutation(api.dashboard.registerAttachment);
  const markSeen = useMutation(api.dashboard.markChatSeen);
  const setReaction = useMutation(api.reactions.setWeb);
  const branchChat = useAction(api.dashboard.branchChat);
  const rewindChat = useMutation(api.dashboard.rewindChat);
  const resetChat = useAction(api.dashboard.resetChat);
  const setPinned = useMutation(api.dashboard.setChatPinned);
  const noteFromChat = useMutation(api.notes.fromChat);
  const jotNote = useMutation(api.notes.jot);
  const computerQuery = useOptionalQuery(api.computers.options, selectedId && !ownerChatReady ? "skip" : {
    key: dashboardKey, ...(selectedId ? { conversationId: selectedId } : newIn ? { projectId: newIn.id } : {}),
  });
  const computerOptions = computerQuery.value;
  const selectComputer = useMutation(api.computers.select);
  const [draftComputer, setDraftComputer] = useState<{ scope: string; id: Id<"runners"> }>();
  const [changingComputer, setChangingComputer] = useState(false);
  const draftTarget = !selectedId && computerOptions !== null && draftComputer?.scope === draftScope ? draftComputer.id : undefined;
  const modelQuery = useOptionalQuery(api.models.options, selectedId && !ownerChatReady ? "skip" : {
    key: dashboardKey, ...(selectedId ? { conversationId: selectedId } : newIn ? { projectId: newIn.id } : {}), ...(draftTarget ? { runnerId: draftTarget } : {}),
  });
  // Perry's suggestions follow the owner's data live; this clock only moves on, so one whose time has passed goes too.
  const [suggestClock, setSuggestClock] = useState(() => Math.floor(Date.now() / SUGGESTION_REFRESH_MS));
  useEffect(() => {
    if (selectedId || embed) return;
    return visibleInterval(() => setSuggestClock(Math.floor(Date.now() / SUGGESTION_REFRESH_MS)), SUGGESTION_REFRESH_MS);
  }, [selectedId, embed]);
  const suggestedNow = useQuery(api.suggestions.forNewChat, selectedId || embed ? "skip" : { key: dashboardKey, at: suggestClock });
  // The clock's tick is a new query that answers a moment later; the last answer stays up until it does, so the chips do not blink.
  const lastSuggested = useRef<string[] | undefined>(undefined);
  if (suggestedNow !== undefined) lastSuggested.current = suggestedNow;
  const suggested = suggestedNow ?? lastSuggested.current;
  const defaultAccess = useQuery(api.dashboard.getDefaultAccess, { key: dashboardKey });
  const lastPicks = useQuery(api.dashboard.getLastPicks, { key: dashboardKey });
  const defaultEngine = useQuery(api.dashboard.getDefaultEngine, { key: dashboardKey });
  // The heads-up about the engine's limit the owner closed, until it changes.
  // The note about Perry moving the chat to another engine the owner closed, by when it moved.
  const [movedSeen, setMovedSeen] = useState(0);
  const setChatModel = useMutation(api.dashboard.setChatModel).withOptimisticUpdate((store, args) => {
    const current = store.getQuery(api.dashboard.getChat, { key: args.key, id: args.id });
    if (current) store.setQuery(api.dashboard.getChat, { key: args.key, id: args.id }, { ...current, model: args.model, engine: args.engine ?? current.engine });
  });
  const setChatEffort = useMutation(api.dashboard.setChatEffort).withOptimisticUpdate((store, args) => {
    const current = store.getQuery(api.dashboard.getChat, { key: args.key, id: args.id });
    if (current) store.setQuery(api.dashboard.getChat, { key: args.key, id: args.id }, { ...current, effort: args.effort });
  });
  const setChatAccess = useMutation(api.dashboard.setChatAccess).withOptimisticUpdate((store, args) => {
    const current = store.getQuery(api.dashboard.getChat, { key: args.key, id: args.id });
    if (current) store.setQuery(api.dashboard.getChat, { key: args.key, id: args.id }, { ...current, access: args.access });
  });

  /**
   * What was picked for a chat not sent yet. Unset carries over the last chat's model and level
   * (and the default access); "" is the default model or level, picked on purpose.
   */
  const [draftModel, setDraftModel] = useState<string>();
  const [draftEngine, setDraftEngine] = useState<EngineKind>();
  const [draftEffort, setDraftEffort] = useState<string>();
  const [draftAccess, setDraftAccess] = useState<Access>();
  const draftControl = useRef<DraftHandle>(null);
  const setDraft = useCallback((text: string) => draftControl.current?.write(text), []);
  const { skills, refresh: refreshSkills } = useSkills();
  const skillNames = useMemo(() => new Set((skills ?? []).filter((skill) => !skill.problem).map((skill) => skill.name)), [skills]);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState<Pending[]>([]);
  /** The /compact being waited on, to say when it is done. */
  const [compaction, setCompaction] = useState<Id<"codexTurns"> | null>(null);
  const [files, setFiles] = useFileDrafts(draftScope);
  const [uploading, setUploading] = useState<{ index: number; total: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef<{ id: ChatId | null; scope: string; controller: AbortController } | null>(null);
  /** The chat page has gone (another page of the dashboard opened): a send it stops is kept, not taken back. */
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => { left.current = true; submitting.current?.controller.abort(); };
  }, []);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  useEffect(() => setEditing(null), [selectedId]);
  const [queueEdit, setQueueEdit] = useState<QueueEdit | null>(null);
  const editQueued = useMutation(api.queue.edit);
  const [renaming, setRenaming] = useState(false);
  const [removing, setRemoving] = useState(false);
  /** A new project is being made for this chat to move into. */
  const [creatingProject, setCreatingProject] = useState(false);
  const composer = useRef<ComposerHandle>(null);
  const compactionStatus = useQuery(api.dashboard.getCompaction, compaction ? { key: dashboardKey, id: compaction } : "skip");

  // Remember the open chat, for the next visit to the root.
  useEffect(() => {
    try { if (paramId && !embed) window.localStorage.setItem(ACTIVE_CHAT, paramId); }
    catch { /* Chat navigation still works without a remembered last chat. */ }
  }, [paramId]);
  useEffect(() => { if (!embed) document.title = summary?.title ? `${summary.title} · Perry` : selectedId ? "Perry" : "New chat · Perry"; }, [summary?.title, selectedId, embed]);
  // A new chat, or another one, starts with a clean composer state.
  useEffect(() => {
    setError(""); setNotice("");
    if (!paramId) window.setTimeout(() => composer.current?.focus(), 0);
  }, [paramId]);
  // Needs you starts an answer here with ?draft=, which is taken in, then out of the address.
  const handed = search.get("draft");
  // A new chat started inside a project (?project=) is in it from its first message.
  useEffect(() => {
    if (!handed) return;
    setDraft(handed);
    router.replace("/chat", { scroll: false });
    window.setTimeout(() => composer.current?.focus(), 0);
  }, [handed, router]);

  // What is in an open chat is seen, and so is each reply that lands while it is open and in view.
  useEffect(() => {
    if (!selectedId || !summary?.unseen) return;
    const mark = () => { if (document.visibilityState === "visible") void markSeen({ key: dashboardKey, id: selectedId }).catch(() => {}); };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [selectedId, summary?.unseen, dashboardKey, markSeen]);
  // Opening a chat counts as having seen it, so the first reply after is unseen only if you left.
  useEffect(() => {
    if (selectedId && chat && !chat.isRunning) void markSeen({ key: dashboardKey, id: selectedId }).catch(() => {});
  }, [selectedId, Boolean(chat), chat?.isRunning, dashboardKey, markSeen]);

  // A message you sent stops being shown from here once the server lists it (as pending, or in the history).
  // Delivery is reconciled against the server's messages, never just a change in the running flag.
  useEffect(() => {
    // Listed by the server, an unsent message is sent: it leaves the outbox too.
    for (const message of messages) if (message.role === "user" && message.attachmentKey && outbox.current.has(message.attachmentKey)) {
      outbox.current.delete(message.attachmentKey);
      void removeOutboxJob(message.attachmentKey);
    }
    setPending((items) => {
      const counts = new Map<string, number>();
      for (const message of messages) if (message.role === "user") counts.set(message.text, (counts.get(message.text) ?? 0) + 1);
      const consumed = new Map<string, number>();
      let changed = false;
      const next = items.flatMap((item) => {
        if (item.id !== selectedId) return [item];
        if (item.correlated) {
          if (!messages.some(message => message.role === "user" && message.attachmentKey === item.requestId)) return [item];
          changed = true;
          return [];
        }
        const baselineCount = Math.max(item.baselineCount, consumed.get(item.text) ?? 0);
        if ((counts.get(item.text) ?? 0) > baselineCount) {
          consumed.set(item.text, baselineCount + 1);
          changed = true;
          return [];
        }
        if (baselineCount !== item.baselineCount) { changed = true; return [{ ...item, baselineCount }]; }
        return [item];
      });
      return changed ? next : items;
    });
  }, [messages, selectedId]);
  // Blob previews of a just-sent message are memory; each is freed the moment its
  // row stops being shown, and the rest when the screen goes.
  const previews = useRef<Set<string>>(new Set());
  useEffect(() => {
    const live = new Set<string>();
    for (const item of pending) for (const attachment of item.attachments) if (attachment.url.startsWith("blob:")) live.add(attachment.url);
    for (const url of previews.current) if (!live.has(url)) URL.revokeObjectURL(url);
    previews.current = live;
  }, [pending]);
  useEffect(() => () => { for (const url of previews.current) URL.revokeObjectURL(url); }, []);
  // The end of the timeline says it is compacting, then that it compacted (nowLines); only why it could not is said here.
  useEffect(() => {
    if (!compactionStatus || compactionStatus.status === "queued" || compactionStatus.status === "running") return;
    if (compactionStatus.status !== "done") setNotice(`Could not compact: ${compactionStatus.error ?? "no reason was given."}`);
    setCompaction(null);
  }, [compactionStatus]);

  const shownPending = useMemo(() => pending.filter((item) => selectedId ? item.id === selectedId : item.scope === draftScope), [pending, selectedId, draftScope]);
  // A message that could not be sent waits for the owner (Retry), not for a reply.
  const waiting = shownPending.some((item) => !item.failed) || Boolean(chat?.isRunning);
  // What waits its turn, in the order it will go, after what is going on now (up-next.tsx); a message that
  // waits behind nothing (it joins the reply running, or starts next) stays with the conversation.
  const upNext = useMemo((): UpNextItem[] => [
    ...messages.flatMap((message) => message.queued && !message.queued.now ? [{ key: message.queued.id, text: message.text, attachments: message.attachments, queued: message.queued, delivery: message.delivery }] : [])
      .sort((a, b) => a.queued.position - b.queued.position),
    ...shownPending.flatMap((item) => item.queued && !item.failed ? [{ key: `sending-${item.requestId}`, text: item.text, attachments: item.attachments, delivery: item.delivery }] : []),
  ], [messages, shownPending]);
  const conversation = useMemo(() => messages.filter((message) => !message.queued || message.queued.now), [messages]);
  // Only a window of rows is mounted: the newest, while the reader is at the end. Earlier ones that are loaded wait out
  // of the page (no DOM, no render) until the reader asks for them; past MAX_MOUNTED the newest wait below the window
  // (from `after`, the first of them, on) until the reader scrolls back down; reading the end again lets the earlier ones
  // go. Keyed on the chat, so another chat starts at the default and nothing is kept per revision. `after` is a message
  // id, not a count: a new message joins the rows below without moving the window, and a rewind (edit, regenerate)
  // that removes it puts the window back at the end.
  // `rows` is what the reader asked for, which can be more than is loaded yet; past MAX_MOUNTED, only rows that are
  // there push the newest below the window, so a short first page of the chat pushes out only as many as it brought.
  const [rowWindow, setRowWindow] = useState<{ chat: string | null; rows: number; after?: string }>({ chat: selectedId, rows: MOUNTED_ROWS });
  // Messages still on their way (the newest page carries them beside its own) do not push a saved row out of the window.
  const savedRows = conversation.length - conversation.reduce((count, message) => count + (message.pending ? 1 : 0), 0);
  const afterIndex = rowWindow.chat === selectedId && rowWindow.after !== undefined ? conversation.findIndex((message) => message.id === rowWindow.after && !message.pending) : -1;
  const askedBelow = afterIndex >= 0 ? savedRows - afterIndex : 0;
  // While the chat opens, only its last rows; all of the window once it has filled (below), and from the start when the
  // chat opens at a row in its history (the place it was left, or a link to a message), which has to be there to be found.
  const [filled, setFilled] = useState<{ chat: string | null; rows: number }>({ chat: null, rows: FIRST_ROWS });
  const opensInHistory = useMemo(() => Boolean(selectedId && leftInHistory(selectedId)), [selectedId]);
  const drawn = opensInHistory || search.has("message") || search.has("run") ? Infinity : filled.chat === selectedId ? filled.rows : FIRST_ROWS;
  const wanted = Math.min(rowWindow.chat === selectedId ? rowWindow.rows : MOUNTED_ROWS, savedRows - askedBelow);
  const fitting = Math.min(wanted, drawn);
  const filling = fitting < wanted;
  // A reader who scrolled up already keeps the row they are at: at the very top the browser doesn't hold it by itself.
  const keepRow = useChatEvent(() => { if (!atBottom) beginPagination(false); });
  useEffect(() => {
    if (!selectedId || messageStatus === "LoadingFirstPage" || drawn === Infinity) return;
    // Filled: from here on the window alone decides, so rows asked for later are not held back.
    if (!filling) { setFilled({ chat: selectedId, rows: Infinity }); return; }
    let timer: number | undefined;
    const frame = requestAnimationFrame(() => { timer = window.setTimeout(() => { keepRow(); setFilled({ chat: selectedId, rows: drawn + FILL_STEP }); }, 0); });
    return () => { cancelAnimationFrame(frame); window.clearTimeout(timer); };
  }, [selectedId, messageStatus, drawn, filling, keepRow]);
  const belowRows = askedBelow + Math.max(0, fitting - MAX_MOUNTED);
  const mountedRows = Math.min(fitting, MAX_MOUNTED);
  const hiddenRows = savedRows - belowRows - mountedRows;
  // Rows the window gains above the first one on the page come in a step at a time (stepRows), a frame apart, the row
  // being read kept still; a jump (Jump to latest, a link to a message) mounts its window at once. `topRow` is the first
  // row the page had at its last commit: while the window starts above it, a render the click or the next frame asked
  // for (`stepping`) mounts one step more, and any other render (a page arriving, whose list alone is a frame's work)
  // none.
  const topRow = useRef<{ chat: string | null; id?: string }>({ chat: null });
  const stepping = useRef(false);
  const topIndex = topRow.current.chat === selectedId && topRow.current.id !== undefined ? conversation.findIndex((message) => message.id === topRow.current.id) : -1;
  // The initial fill already limits each paint. Start stepping only once that window is full.
  const shownFrom = drawn === Infinity && topIndex > hiddenRows && topIndex < savedRows - belowRows ? topIndex - (stepping.current ? stepRows(conversation, topIndex - 1, hiddenRows - 1, -1) : 0) : hiddenRows;
  const [, setStep] = useState(0);
  const entering = useMemo(() => new Set(topIndex > shownFrom ? conversation.slice(shownFrom, topIndex).map((message) => message.id) : []), [conversation, shownFrom, topIndex]);
  const mounted = useMemo(() => shownFrom || belowRows ? conversation.slice(shownFrom, belowRows ? savedRows - belowRows : undefined) : conversation,
    [conversation, shownFrom, belowRows, savedRows]);
  /** The first message of the newest `below` saved rows: the window's `after`. */
  const firstOfLast = (below: number) => below > 0 ? conversation[savedRows - below]?.id : undefined;
  // Rows past MAX_MOUNTED that have loaded go below the window by id once they are there, so a later rewind or new
  // message does not move them (a count from the end would); a window whose first row below is gone (a rewind removed
  // it) is back at the end.
  useLayoutEffect(() => {
    if (rowWindow.chat !== selectedId) return;
    // Only once every row asked for is there (or the chat's start is): the page being loaded must still count.
    if ((rowWindow.rows > MAX_MOUNTED && fitting > MAX_MOUNTED && (fitting >= rowWindow.rows || messageStatus === "Exhausted"))
      || (rowWindow.after !== undefined && afterIndex < 0)) {
      setRowWindow({ chat: selectedId, rows: mountedRows, after: belowRows > 0 ? conversation[savedRows - belowRows]?.id : undefined });
    }
  }, [rowWindow, selectedId, fitting, afterIndex, mountedRows, belowRows, conversation, savedRows, messageStatus]);
  /** Bring a step of the newer rows below the window back, letting as many of its oldest go. */
  const showNewer = () => setRowWindow({ chat: selectedId, rows: mountedRows, after: firstOfLast(belowRows - stepRows(conversation, savedRows - belowRows, savedRows, 1)) });
  /** A window holding row `index` of the conversation, with room around it, mounted at once. */
  const showAround = useChatEvent((index: number) => {
    topRow.current = { chat: null };
    setRowWindow({ chat: selectedId, rows: MAX_MOUNTED, after: firstOfLast(Math.max(0, savedRows - index - Math.floor(MAX_MOUNTED / 2))) });
  });
  // A queued message edited in the composer that started meanwhile: the words stay in the composer, unsaved.
  useEffect(() => {
    if (!queueEdit || queueEdit.conversationId !== selectedId || messageStatus === "LoadingFirstPage" || upNext.some((item) => item.queued?.id === queueEdit.id)) return;
    setQueueEdit(null);
    setError("That message started before your edit was saved. Your words are still in the composer.");
  }, [queueEdit, upNext, messageStatus, selectedId]);
  // Leaving the chat mid-edit drops the edit, and the chat's own draft is what it finds when it comes back.
  const queueEditNow = useRef(queueEdit);
  useLayoutEffect(() => { queueEditNow.current = queueEdit; }, [queueEdit]);
  useEffect(() => () => {
    const left = queueEditNow.current;
    if (!left) return;
    writeDraft(`perry.prompt.${left.conversationId}`, left.stash);
    setQueueEdit(null);
  }, [selectedId]);
  // Every step Perry takes: listed as they come while a reply is on its way, and kept with the reply after.
  const work = workQuery;
  const fileQuery = useOptionalQuery(api.dashboard.getChatFiles, chatArgs);
  const chatFiles = fileQuery.value;
  const { workOf, liveWork, failedWork, compaction: compacting, lastReply } = useMemo(() => pairWork(work ?? [], messages), [work, messages, deadlineRevision]);
  // A reply is on its way, held for a usage reset too (its row says so, and the end of the timeline says when), but
  // not messages sent during a /compact, which wait behind it under Up next rather than show a reply working.
  const replying = !(summary?.isAgent && !summary.taskId) && Boolean(chat?.waiting || liveWork || (waiting && compacting?.status !== "running"));
  // The message the reply on its way is for: the oldest of yours not saved yet, listed by the server or still on its way
  // there. Never a follow-up (one that joins a reply, or sent while one runs): that keeps its own marker. Its stage is said
  // in the reply's working row, not under it.
  const replyHead = useMemo(() => {
    if (!replying) return undefined;
    const listed = conversation.find((message) => message.role === "user" && message.pending && !message.steer && !message.delivery?.following
      && message.delivery?.stage !== "stopped" && message.delivery?.stage !== "failed");
    if (listed) return { key: listed.attachmentKey ?? listed.id, row: listed.id, at: listed.createdAt, delivery: listed.delivery };
    const sending = shownPending.find((item) => !item.failed && !item.queued && !item.duringReply);
    return sending && { key: sending.requestId, row: `pending:${sending.requestId}`, at: sending.createdAt, delivery: sending.delivery };
  }, [replying, conversation, shownPending]);
  // When it was sent, as first seen: kept by its key (the request id a sent message is listed under), so the working
  // time does not jump when the server's own time for it replaces this computer's.
  // `late`: first seen once its computer had taken it (opened or reloaded mid-reply), so any slot wait went unseen here.
  const [replySent, setReplySent] = useState<{ key: string; at: number; late: boolean } | undefined>(undefined);
  if (replyHead && replySent?.key !== replyHead.key) setReplySent({ key: replyHead.key, at: replyHead.at, late: !UNCLAIMED.has(replyHead.delivery?.stage ?? "sending") });
  const sentAt = replyHead && (replySent?.key === replyHead.key ? replySent.at : replyHead.at);
  // A slot wait is not working time: once a slot frees, the time counts from then. A wait that went unseen here is told by
  // the turn: one taken a slot notice or more after the send waited, and counts from when it was taken, as whoever
  // watched saw it. Only when first seen late, so the time never jumps back while watched.
  const late = replyHead !== undefined && replySent?.key === replyHead.key && replySent.late;
  const unseenWait = late && sentAt !== undefined && workingSince !== undefined && workingSince - sentAt >= SLOT_NOTICE_MS ? workingSince : 0;
  const replySince = sentAt !== undefined ? Math.max(sentAt, slot.freedAt ?? 0, unseenWait)
    : workingSince !== undefined && liveWork ? Math.max(liveWork.startedAt, workingSince) : workingSince;
  const historicalWork = useStableRecords(useMemo(() => [...workOf.values()], [workOf]), workKey);
  const stableWorkOf = useMemo(() => new Map(historicalWork.map((item) => [item.runId, item])), [historicalWork]);
  const rowWork = useMemo(() => new Map([...workOf].map(([id, item]) => [id, stableWorkOf.get(item.runId)])), [workOf, stableWorkOf]);
  // Each reply's agents, the same array while they are the same agents, so a refetch of the chat's agents (one of them
  // working) re-renders only the rows whose agents changed, not every row with one.
  const shownRowAgents = useRef(new Map<string, ChatAgent[]>());
  const rowAgents = useMemo(() => {
    const next = new Map<string, ChatAgent[]>();
    for (const [id, item] of rowWork) {
      const found = agentsForWork(agents, item);
      if (!found) continue;
      const before = shownRowAgents.current.get(id);
      next.set(id, before?.length === found.length && before.every((agent, index) => agent === found[index]) ? before : found);
    }
    return next;
  }, [agents, rowWork]);
  useLayoutEffect(() => { shownRowAgents.current = rowAgents; }, [rowAgents]);
  const timeline = useMemo(() => {
    const anchors = new Map<string, string>();
    for (const message of conversation) {
      if (message.pending) continue;
      if (message.runId) anchors.set(message.runId, message.id);
      for (const runId of rowWork.get(message.id)?.runIds ?? []) anchors.set(runId, message.id);
    }
    const byMessage = new Map<string, Artifact[]>();
    const live = new Set([...(liveWork?.runIds ?? []), ...(failedWork?.runIds ?? [])]);
    const current: Artifact[] = [];
    for (const artifact of artifacts ?? []) {
      const anchor = anchors.get(artifact.runId);
      if (anchor) byMessage.set(anchor, [...(byMessage.get(anchor) ?? []), artifact]);
      else if (live.has(artifact.runId)) current.push(artifact);
    }
    // Cards keep the same sibling key as a live run becomes a saved reply, preserving unsaved inputs.
    const entries: Array<{ key: string; message: typeof conversation[number] } | { key: string; pending: Pending } | { key: string; artifact: Artifact }
      | { key: string; live: true; from?: number } | { key: string; work: Turn; from?: number; before: number }> = [];
    let from: number | undefined;
    const insertReply = () => {
      if (replying && !entries.some((entry) => "live" in entry)) entries.push({ key: `live:${selectedId}`, live: true, from });
    };
    for (const message of conversation) {
      if (replying && message.steer && (!liveWork || liveWork.runIds.includes(message.steer.runId))) {
        // A message sent into the reply stays where it was sent: what the reply did before it above, what it does
        // after below, whether Claude has taken it yet or not. Only one read after the reply (late) goes below it.
        if (message.steer.status !== "late") {
          if (liveWork) entries.push({ key: `work-before:${message.id}`, work: liveWork, from, before: message.createdAt });
          from = message.createdAt;
        } else insertReply();
      }
      entries.push({ key: message.id, message });
      for (const artifact of byMessage.get(message.id) ?? []) entries.push({ key: `interactive:${artifact.id}`, artifact });
    }
    for (const pending of shownPending) {
      if (pending.queued && !pending.failed) continue;
      if (pending.duringReply) insertReply();
      entries.push({ key: `pending:${pending.requestId}`, pending });
    }
    insertReply();
    for (const artifact of current) entries.push({ key: `interactive:${artifact.id}`, artifact });
    return entries;
  }, [conversation, rowWork, artifacts, shownPending, liveWork, failedWork, replying, selectedId]);
  // What is mounted: from the first mounted message on (what sits with an earlier message goes with it), up to the first
  // message below the window (with all that comes after it: the reply on its way, messages still being sent).
  const shownTimeline = useMemo(() => {
    if (!shownFrom && !belowRows) return timeline;
    const first = shownFrom ? Math.max(0, timeline.findIndex((entry) => entry.key === mounted[0]?.id)) : 0;
    const next = belowRows ? timeline.findIndex((entry) => entry.key === conversation[savedRows - belowRows]?.id) : -1;
    return timeline.slice(first, next >= first ? next : undefined);
  }, [timeline, mounted, shownFrom, belowRows, conversation, savedRows]);

  const { scroller, atBottom, onScroll, followLiveReply, jumpToLatest, release: releaseScroll, readerRevision, beginPagination, restorePagination } = useChatScroll(selectedId, Boolean(selectedId) && chat !== undefined && messageStatus !== "LoadingFirstPage", belowRows === 0);
  // Text commits stay in the live leaf; structural changes only follow while
  // the reader has opted in. Pagination restores its visible message instead.
  // Rows stepped in above while a page is still on its way (one is asked for ahead) are put back at once too.
  const restoredFrom = useRef(shownFrom);
  useLayoutEffect(() => {
    const stepped = restoredFrom.current !== shownFrom;
    restoredFrom.current = shownFrom;
    if (messageStatus !== "LoadingMore" || stepped) restorePagination();
    followLiveReply();
  }, [selectedId, messages.length, hiddenRows, shownFrom, belowRows, artifacts?.length, shownPending.length, waiting, liveWork?.stepCount, here.length, upNext.length, messageStatus, restorePagination, followLiveReply]);
  // The first rows of a chat of short messages can leave the screen part empty: more join before it is painted, so nothing moves.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (filling && element && element.scrollHeight <= element.clientHeight) setFilled({ chat: selectedId, rows: drawn + FILL_STEP });
  }, [filling, drawn, selectedId, scroller]);
  // Back at the end, the older rows go: unmounted here, and the query drops its older pages.
  useEffect(() => {
    if (!atBottom || !selectedId) return;
    setRowWindow((now) => now.chat === selectedId && (now.rows > MOUNTED_ROWS || now.after !== undefined) ? { chat: selectedId, rows: MOUNTED_ROWS } : now);
    trimTo(MOUNTED_ROWS);
  }, [atBottom, selectedId, trimTo]);
  // The first row on the page, noted at each commit; while rows wait above it in the window, the next step comes next
  // frame, with the row being read noted first and put back after (restorePagination, above), in the same task so
  // nothing moves between. At every commit, not on its inputs: a step rendered and dropped for another (a query that
  // changed meanwhile) must not leave the rest waiting.
  const stepFrame = useRef(0);
  useLayoutEffect(() => {
    topRow.current = { chat: selectedId, id: conversation[shownFrom]?.id };
    stepping.current = false;
    // None left (all in, or a jump mounted its window at once): a frame still asked for would note a row to keep still
    // that nothing puts back, and the end would stop being followed.
    if (shownFrom <= hiddenRows) { cancelAnimationFrame(stepFrame.current); stepFrame.current = 0; return; }
    if (stepFrame.current) return;
    stepFrame.current = requestAnimationFrame(() => {
      stepFrame.current = 0;
      beginPagination(false);
      stepping.current = true;
      flushSync(() => setStep((step) => step + 1));
    });
  });
  useEffect(() => () => { cancelAnimationFrame(stepFrame.current); stepFrame.current = 0; }, []);
  // What the reader will see next, parsed and highlighted while the page is idle (markdown.tsx, warmMarkdown), so
  // mounting it is only React's and the browser's work: the rows nearest the window above it and below it, in turn.
  useEffect(() => {
    if (!selectedId || (shownFrom === 0 && belowRows === 0) || typeof requestIdleCallback === "undefined") return;
    const above = conversation.slice(Math.max(0, shownFrom - WARM_ROWS), shownFrom).reverse();
    const below = conversation.slice(savedRows - belowRows, savedRows - belowRows + WARM_ROWS);
    const queue = Array.from({ length: Math.max(above.length, below.length) }, (_, index) => [above[index], below[index]]).flat().filter((row) => row !== undefined);
    // One row at least each time, and within a second however busy the page is: a reader scrolling all the time leaves
    // the page few idle moments, and these rows are the ones that will be mounted.
    const warm = (deadline: IdleDeadline) => {
      do {
        const row = queue.shift();
        if (row) warmMarkdown(row.text, row.role === "user" ? skillNames : undefined);
      } while (queue.length && deadline.timeRemaining() > 2);
      if (queue.length) handle = requestIdleCallback(warm, { timeout: 1000 });
    };
    let handle = requestIdleCallback(warm, { timeout: 1000 });
    return () => cancelIdleCallback(handle);
  }, [selectedId, conversation, shownFrom, belowRows, savedRows, skillNames]);
  /**
   * "Load earlier messages": the rows already loaded first, then the next page from the server. One page more than
   * that is asked for, so the next click finds its rows loaded and made ready while the page was idle (warmMarkdown,
   * above) rather than arriving to be parsed and highlighted as they mount.
   */
  const loadEarlier = () => {
    beginPagination();
    stepping.current = true;
    setRowWindow({ chat: selectedId, rows: Math.max(mountedRows + MOUNT_STEP, rowWindow.chat === selectedId ? rowWindow.rows : MOUNTED_ROWS), after: firstOfLast(belowRows) });
    if (hiddenRows < 2 * MOUNT_STEP && messageStatus === "CanLoadMore") loadMore(2 * MOUNT_STEP - hiddenRows);
  };
  /** Scrolled down to the bottom of a window that is not the chat's end: the next newer rows, the row being read kept still. */
  const loadNewer = useChatEvent(() => {
    beginPagination(false);
    flushSync(showNewer);
  });
  /** "Jump to latest" from anywhere: the window goes back to the end first. */
  const jumpToEnd = () => {
    topRow.current = { chat: null };
    if (belowRows) setRowWindow({ chat: selectedId, rows: MOUNTED_ROWS });
    jumpToLatest();
  };
  const locatedMessage = useRef("");
  const sourceScrollIntent = useRef<{ source: string; revision: number } | null>(null);
  const sourceMessage = search.get("message");
  const sourceRun = search.get("run");
  useEffect(() => {
    if (!sourceMessage && !sourceRun) { sourceScrollIntent.current = null; locatedMessage.current = ""; return; }
    const source = selectedId + ":message:" + sourceMessage + ":run:" + sourceRun;
    if (sourceScrollIntent.current?.source !== source) sourceScrollIntent.current = { source, revision: readerRevision.current };
    if (locatedMessage.current === source || sourceScrollIntent.current.revision !== readerRevision.current) return;
    const target = sourceMessage ? document.getElementById(`message-${sourceMessage}`) : scroller.current?.querySelector(`[data-run="${CSS.escape(sourceRun ?? "")}"]`);
    if (target) {
      releaseScroll();
      target.scrollIntoView({ block: "center", behavior: "auto" });
      locatedMessage.current = source;
      return;
    }
    // Loaded but not mounted: move the window to it. Not loaded yet: ask for the next page.
    const at = shownFrom || belowRows ? conversation.findIndex((message) => sourceMessage ? message.attachmentKey === sourceMessage : message.runId === sourceRun || rowWork.get(message.id)?.runIds.some((runId) => runId === sourceRun)) : -1;
    if (at >= 0 && (at < shownFrom || at >= savedRows - belowRows)) showAround(at);
    else if (messageStatus === "CanLoadMore") loadMore(50);
  }, [selectedId, sourceMessage, sourceRun, messages.length, hiddenRows, shownFrom, belowRows, savedRows, conversation, rowWork, showAround, messageStatus, loadMore, releaseScroll, readerRevision]);

  const models = modelQuery.value?.models;
  // The chat's engine; a chat not sent yet is on the owner's default, unless a model was picked for it. None while there is neither.
  const preferredEngine = draftEngine ?? lastPicks?.engine;
  const targetEngines = computerOptions?.computers.find((item) => item.id === draftTarget)?.engines;
  const engine: EngineKind | undefined = selectedId ? chat?.engine
    : preferredEngine && targetEngines?.length && !targetEngines.includes(preferredEngine) ? (defaultEngine && targetEngines.includes(defaultEngine) ? defaultEngine : targetEngines[0]) : preferredEngine;
  // Perry never picks an engine for the owner: with none for this chat and no default, it asks (below).
  const noEngine = defaultEngine === null && !engine && !chat?.contact && (!selectedId || chat !== undefined);
  const candidateModel = selectedId ? chat?.model : draftModel ?? lastPicks?.model;
  const model = (selectedId || models?.some(option => option.id === candidateModel && option.engine === engine) ? candidateModel : undefined) || currentModel(models ?? [], undefined, engine);
  // The thinking levels are the model's own; a level it does not take is kept but unused.
  const modelInfo = chatModel(models ?? [], model, engine);
  const efforts = modelInfo?.efforts ?? [];
  const pickedEffort = (selectedId ? chat?.effort : draftEffort ?? lastPicks?.effort) || undefined;
  const effort = modelInfo && effortUnused(modelInfo, pickedEffort) ? undefined : pickedEffort;
  const access: Access = (selectedId ? chat?.access : draftAccess) ?? defaultAccess ?? "supervised";
  // The chat's engine near or at its plan's limit, said before a reply fails for it.
  const engineUsage = planLimits?.engines.find((item) => item.kind === engine)?.usage;
  const limit = chat?.contact || !engine ? null : limitWarning(engine, engineUsage, now);
  const fail = (cause: unknown) => setError(errorText(cause));
  const computers = computerOptions?.computers ?? [];
  const usableComputers = computers.filter((item) => item.online && item.engines.length);
  const currentComputer = computerOptions?.current ?? draftTarget;
  const showComputers = usableComputers.length > 1 || Boolean(currentComputer && usableComputers.length && !usableComputers.some(item => item.id === currentComputer));
  async function applyComputer(id: string) {
    if (changingComputer || busy || waiting || submitting.current) return;
    if (!selectedId && id === "auto") { setDraftComputer(undefined); return; }
    const target = usableComputers.find((item) => item.id === id);
    if (!target) return;
    if (!selectedId) { setDraftComputer({ scope: draftScope, id: target.id }); return; }
    setChangingComputer(true);
    setError("");
    try { await selectComputer({ key: dashboardKey, conversationId: selectedId, runnerId: target.id }); }
    catch (cause) { fail(cause); }
    finally { setChangingComputer(false); }
  }
  /** A note made from this chat: one reply, or with no message the whole chat; said with a way to open it. */
  const saveAsNote = async (messageId?: string) => {
    if (!selectedId) return;
    try {
      const made = await noteFromChat({ key: dashboardKey, conversationId: selectedId, ...(messageId ? { messageId } : {}) });
      toast.success(`Saved as the note “${made.title}”.`, { action: { label: "Open", onClick: () => router.push(noteHref(made.id)) } });
    } catch (cause) {
      toast.error(`Couldn't save it: ${errorText(cause)}`);
    }
  };

  /** Pick a model by its "<engine>/<id>" key; another engine's moves the chat there. */
  function applyModel(key: string) {
    const parsed = parseModelKey(key);
    // A bare id is one of the chat's own engine's models.
    const next = { id: parsed.id, engine: parsed.engine ?? engine };
    if (!next.engine) return;
    const picked = models?.find((item) => item.engine === next.engine && item.id === next.id);
    if (picked && pickedEffort && effortUnused(picked, pickedEffort)) {
      setNotice(`${picked.name} doesn't take the ${pickedEffort} thinking level, so it thinks at its default here.`);
    } else if (selectedId && engine && next.engine !== engine) {
      setNotice(`This chat moves to ${ENGINE_LABELS[next.engine]}, which picks up from the chat so far.`);
    }
    if (!selectedId) {
      setDraftEngine(next.engine);
      return setDraftModel(next.id);
    }
    void setChatModel({ key: dashboardKey, id: selectedId, model: next.id || undefined, engine: next.engine }).catch(fail);
  }
  function applyEffort(next: string | undefined) {
    if (!selectedId) return setDraftEffort(next ?? "");
    void setChatEffort({ key: dashboardKey, id: selectedId, effort: next }).catch(fail);
  }
  function applyAccess(next: Access) {
    if (!selectedId) return setDraftAccess(next);
    void setChatAccess({ key: dashboardKey, id: selectedId, access: next }).catch(fail);
  }

  /** Add files from the picker, a paste or a drop, turning away what cannot be sent. */
  function addFiles(added: File[]) {
    if (!added.length) return;
    const tooBig = added.filter((file) => file.size > MAX_BYTES);
    const empty = added.filter((file) => file.size === 0);
    const usable = added.filter((file) => file.size > 0 && file.size <= MAX_BYTES);
    const left = usable.length - Math.max(0, MAX_FILES - files.length);
    const problems = [
      tooBig.length ? `${tooBig.map((file) => file.name).join(", ")} ${tooBig.length === 1 ? "is" : "are"} over 50 MB.` : "",
      empty.length ? `${empty.map((file) => file.name).join(", ")} ${empty.length === 1 ? "is" : "are"} empty.` : "",
      left > 0 ? `Only ${MAX_FILES} files fit in one message, so ${left} ${left === 1 ? "was" : "were"} left out.` : "",
    ].filter(Boolean);
    if (problems.length) setError(problems.join(" "));
    setFiles((items) => [...items, ...usable].slice(0, MAX_FILES));
  }

  /** Commands never become messages: they change this chat, then say what they did. */
  async function runCommand(text: string): Promise<boolean> {
    const trimmed = text.trim();
    const modelCommand = parseModelCommand(trimmed);
    if (modelCommand) {
      if (!modelCommand.name) { setDraft(""); setNotice(describeModels(models ?? [], model, engine)); return true; }
      const picked = pickModel(models ?? [], modelCommand.name, pickedEffort, engine);
      // A name that matched nothing, or several models, stays in the box to be fixed.
      if (picked.model) { applyModel(modelKey(picked.model.engine, picked.model.id)); setDraft(""); }
      setNotice(picked.reply);
      return true;
    }
    const thinkCommand = parseThinkCommand(trimmed);
    if (thinkCommand) {
      if (!thinkCommand.level) { setDraft(""); setNotice(describeEfforts(models ?? [], model, pickedEffort, engine)); return true; }
      const picked = pickEffort(models ?? [], model, thinkCommand.level, engine);
      if (picked.ok) { applyEffort(picked.effort); setDraft(""); }
      setNotice(picked.reply);
      return true;
    }
    const accessCommand = parseAccessCommand(trimmed);
    if (accessCommand) {
      if (!accessCommand.mode) { setDraft(""); setNotice(describeAccess(access)); return true; }
      const picked = pickAccess(accessCommand.mode);
      if (picked.access) { applyAccess(picked.access); setDraft(""); }
      setNotice(picked.reply);
      return true;
    }
    const command = trimmed.toLowerCase();
    if (command === "/usage") {
      setDraft("");
      setNotice(describeUsage(engine, engineUsage, Date.now()));
      return true;
    }
    if (command === "/stop") {
      setDraft("");
      if (submitting.current?.scope === draftScope) submitting.current.controller.abort("stop");
      if (selectedId && waiting) await stopChat({ key: dashboardKey, id: selectedId });
      setNotice(selectedId && waiting ? "Stopping." : "Nothing is running.");
      return true;
    }
    if (command === "/pause" || command === "/resume") {
      setDraft("");
      try {
        await setPaused(command === "/pause");
        setNotice(command === "/pause" ? PAUSED_TOAST : "Perry is back on.");
      } catch (cause) { fail(cause); }
      return true;
    }
    if (command === "/reset") {
      setDraft("");
      if (!selectedId) { setNotice("Nothing to reset yet."); return true; }
      setNotice("Starting a fresh chat…");
      try { setNotice(await resetChat({ key: dashboardKey, id: selectedId })); } catch (cause) { setNotice(""); fail(cause); }
      return true;
    }
    if (command === "/note" || command.startsWith("/note ")) {
      setDraft("");
      const words = trimmed.slice(5).trim();
      if (words) {
        try {
          const noted = await jotNote({ key: dashboardKey, text: words });
          toast.success(`Added to your ${noted.title} note.`, { action: { label: "Open", onClick: () => router.push(noteHref(noted.id)) } });
        } catch (cause) { setNotice(errorText(cause)); }
        return true;
      }
      const last = saved.filter((message) => message.role === "assistant").at(-1);
      if (!last) { setNotice("No reply here to save yet. /note <words> adds them to your Inbox note."); return true; }
      await saveAsNote(last.id);
      return true;
    }
    if (command === "/compact") {
      setDraft("");
      try {
        const id = selectedId ? await compactChat({ key: dashboardKey, id: selectedId }) : null;
        setCompaction(id);
        // Under way, the end of the timeline says so (nowLines).
        if (!id) setNotice("Nothing to compact yet.");
      } catch (cause) { setNotice(errorText(cause)); }
      return true;
    }
    return false;
  }

  async function submit(text = draftControl.current?.read() ?? "", mode: "auto" | "queue" = "auto") {
    // Keep typing/focus available while cached history waits for fresh access metadata.
    if (selectedId && (!chat || chat.contact)) return;
    const citations = draftControl.current?.citations() ?? [];
    const message = citedMessage(citations, text);
    if (!citations.length && message.startsWith("/") && files.length === 0 && await runCommand(message)) return;
    // Sent while a reply is running, the message joins that reply (it steers it).
    if ((!message && files.length === 0) || busy || changingComputer || uploading || submitting.current) return;
    const job = makeJob(message, text, citations, files, mode);
    setDraft(""); draftControl.current?.writeCitations([]); setFiles([]); setError(""); setNotice("");
    composer.current?.endDictation();
    await deliver(job);
  }

  function makeJob(message: string, text: string, citations: OutboxJob["citations"], files: File[], mode: OutboxJob["mode"]): OutboxJob {
    const fresh = !selectedId;
    // An embedded chat's first message carries its brief; one made but never answered carries it again.
    const opening = embed && (fresh || (messageStatus !== "LoadingFirstPage" && !messages.some((item) => item.role === "user") && !shownPending.length));
    if (fresh && !newChatRequest.current.has(draftScope)) newChatRequest.current.set(draftScope, embed?.requestId ?? randomUUID());
    if (newChatRequest.current.size > 8) newChatRequest.current.delete(newChatRequest.current.keys().next().value!);
    return {
      requestId: randomUUID(), scope: draftScope, chatId: selectedId, text: opening ? embed.brief(message) : message, draftText: text, citations, mode, files,
      duringReply: !fresh && replying, createdAt: Date.now(),
      ...(fresh ? {
        createRequestId: newChatRequest.current.get(draftScope), ...(newIn ? { projectId: newIn.id } : {}),
        picks: { model, engine, pickedModel: draftModel !== undefined && draftModel === model && draftEngine === engine, effort: pickedEffort ?? "", access: draftAccess, ...(draftTarget ? { runnerId: draftTarget } : {}) },
      } : {}),
    };
  }

  // Speech goes through the same durable outbox, steering and approvals. Never take an unsent draft, citation or file along.
  const sendSpeech = useChatEvent((text: string, media: File[], voice?: VoiceSend) => {
    if (!live || submitting.current || draftScopeNow.current !== draftScope || (selectedId && (chat?.channel !== "web" || chat.contact))) return;
    const job = { ...makeJob(text, text, [], media, "auto"), ...(voice && { voice }) };
    void deliver(job);
    return job.requestId;
  });

  /**
   * Send a message, or send it again: the same request id each time, so the server takes it once however many times
   * it arrives (a double press, a retry, a reconnect, a reload). Until the server lists it, it is kept on this
   * computer (chat-store.ts, the outbox) and shown in the chat; a failure leaves it there with Retry, Edit and Discard.
   */
  async function deliver(job: OutboxJob) {
    if (submitting.current) return false;
    const submission = { id: job.chatId as ChatId | null, scope: job.scope, controller: new AbortController() };
    submitting.current = submission;
    outbox.current.set(job.requestId, job);
    void saveOutboxJob({ ...job, error: undefined });
    const { requestId } = job;
    const optimisticFiles = job.files.map(file => ({ url: URL.createObjectURL(file), fileName: file.name, contentType: file.type || "application/octet-stream" }));
    const row: Pending = {
      id: job.chatId as ChatId | null, scope: job.scope, requestId, correlated: true, text: embed ? embed.shape("user", job.text) : job.text, attachments: optimisticFiles, baselineCount: 0, createdAt: job.createdAt,
      duringReply: job.duringReply, ...(job.mode === "queue" ? { queued: true } : {}),
      delivery: !job.args && job.files.length ? { stage: "uploading", upload: { index: 1, total: job.files.length } } : { stage: "sending" },
    };
    setPending(items => items.some(item => item.requestId === requestId) ? items.map(item => item.requestId === requestId ? row : item) : [...items, row]);
    // Out of reach, it waits in the chat and goes the moment Perry is back, rather than hang on "Sending…".
    if (backendClient.connectionSnapshot() !== "connected") {
      submitting.current = null;
      Object.assign(job, { error: "Perry isn't reachable.", retryable: true });
      void saveOutboxJob(job);
      setPending(items => items.map(item => item.requestId !== requestId ? item : { ...item, delivery: { stage: "failed" }, failed: { error: job.error!, retryable: true } }));
      return false;
    }
    setBusy(true);
    try {
      let id = job.chatId as ChatId | null;
      if (!id) {
        id = await createChat({ key: dashboardKey, requestId: job.createRequestId, ...(job.projectId ? { projectId: job.projectId as Id<"projects"> } : {}) });
        job.chatId = id;
        submission.id = id;
        if (embed && job.createRequestId === embed.requestId) embed.onCreated(id);
        void saveOutboxJob(job);
      }
      setPending(items => items.map(item => item.requestId === requestId ? { ...item, id } : item));
      submission.controller.signal.throwIfAborted();
      if (!job.args) {
        const uploaded: Id<"chatAttachments">[] = [];
        for (const [index, file] of job.files.entries()) {
          setUploading({ index: index + 1, total: job.files.length });
          setPending(items => items.map(item => item.requestId === requestId ? { ...item, delivery: { stage: "uploading", upload: { index: index + 1, total: job.files.length } } } : item));
          // The same upload id and message key each try, so a file sent again is the same attachment.
          uploaded.push(await registerAttachment({ key: dashboardKey, conversationId: id, messageKey: requestId, ...await store(file, `${requestId}-${index}`, submission.controller.signal),
            fileName: file.name, contentType: file.type || "application/octet-stream", size: file.size }));
        }
        setUploading(null);
        submission.controller.signal.throwIfAborted();
        const fresh = Boolean(job.picks);
        const current = !fresh && job.files.length && job.mode !== "queue"
          ? (await backendClient.call<NonNullable<typeof chat>>(api.dashboard.getChat, { key: dashboardKey, id }, { signal: submission.controller.signal })).value
          : null;
        if (current) job.duringReply = current.isRunning && !current.waiting;
        // A new chat takes what was picked before it existed; an existing one already has its own. The dashboard key
        // is added at each send, never kept with the message on disk.
        job.args = { id, text: job.text, attachmentIds: uploaded, messageKey: requestId, mode: job.mode, requestId, ...(job.picks ?? {}), ...(job.voice ?? {}) };
        void saveOutboxJob(job);
      }
      submission.controller.signal.throwIfAborted();
      setPending(items => items.map(item => item.requestId !== requestId ? item : { ...item, duringReply: job.duringReply, delivery: { stage: "sending" } }));
      const args = { ...job.args, key: dashboardKey } as Parameters<typeof sendChat>[0];
      try { await sendChat(args); }
      catch (cause) {
        if (!(cause instanceof WriteOutcomeUnknownError)) throw cause;
        try { await sendChat(args); }
        catch (second) {
          if (!await backendClient.query(api.dashboard.sendReceipt, { key: dashboardKey, id, requestId }).catch(() => false)) throw second;
        }
      }
      outbox.current.delete(requestId);
      void removeOutboxJob(requestId);
      if (job.picks) newChatRequest.current.delete(job.scope);
      // Nobody here to see the server list it: the chat it went to shows it from its history.
      if (job.scope !== draftScopeNow.current) setPending(items => items.filter(item => item.requestId !== requestId));
      const project = job.scope.startsWith("new:") ? job.scope.slice(4) || null : undefined;
      if (job.picks && window.location.pathname === "/chat" && new URL(window.location.href).searchParams.get("project") === project) {
        const created = id;
        setVoiceSession(current => current?.scope === job.scope ? { ...current, created } : current);
        router.replace(`/chat/${id}`);
      }
      // A send already crossing the network must acknowledge before Stop can cover it.
      if (submission.controller.signal.reason === "stop") await stopChat({ key: dashboardKey, id }).catch(fail);
      // Full access is chosen for a chat, never carried into the next new one.
      if (job.picks && job.scope === draftScopeNow.current) {
        setDraftModel(undefined);
        setDraftEngine(undefined);
        setDraftAccess(undefined);
        setDraftComputer(undefined);
      }
      return true;
    } catch (cause) {
      setUploading(null);
      if (submission.controller.signal.aborted && left.current) {
        // Left mid-send: there is no composer to put the words back in, so the message stays in the outbox and goes
        // again by itself when the chat is next open.
        Object.assign(job, { error: "Not sent: the page closed before Perry confirmed it.", retryable: true });
        void saveOutboxJob(job);
        return false;
      }
      if (submission.controller.signal.aborted && job.scope === draftScopeNow.current) {
        // Stopped while sending: the words go back in the composer, as they were.
        unsend(requestId);
        setError("Sending cancelled. Check the chat before sending again.");
        return false;
      }
      // Lost on the way, timed out, refused for load or Perry unreachable behind it: sending again may work. Anything
      // else Perry said no to, a plain 500 included (how the server reports a refusal, such as a reused send id).
      const retryable = !submission.controller.signal.aborted
        && (!(cause instanceof BackendError) || cause instanceof WriteOutcomeUnknownError || [408, 429, 502, 503, 504].includes(cause.status));
      const error = submission.controller.signal.aborted ? "Sending cancelled." : cause instanceof WriteOutcomeUnknownError ? "Perry couldn't confirm it arrived." : errorText(cause);
      Object.assign(job, { error, retryable });
      // Desktop input must not wait on a failed send: release its speech hold. A retry still sends the words.
      if (job.voice && "voiceFinal" in job.voice && job.chatId) {
        void voiceControl({ key: dashboardKey, chat: job.chatId as Id<"conversations">, id: job.voice.voiceFinal, command: "finish" }).catch(() => { /* expires on the server */ });
      }
      void saveOutboxJob(job);
      setPending(items => items.map(item => item.requestId !== requestId ? item : { ...item, delivery: { stage: "failed" }, failed: { error, retryable } }));
      return false;
    } finally {
      setUploading(null);
      submitting.current = null;
      setBusy(false);
    }
  }

  /** Take an unsent message out of the chat and the outbox; with `edit`, its words and files go back in the composer. */
  function unsend(requestId: string, edit = true) {
    const job = outbox.current.get(requestId);
    outbox.current.delete(requestId);
    void removeOutboxJob(requestId);
    setPending(items => items.filter(item => item.requestId !== requestId));
    if (!job || !edit) return job;
    // A new chat's message whose chat was made before it failed is shown in that chat, so it is edited there.
    if ((job.scope === draftScopeNow.current || (job.chatId !== null && job.chatId === draftScopeNow.current)) && draftControl.current) {
      setFiles(items => [...job.files, ...items].slice(0, MAX_FILES));
      setDraft([job.draftText, draftControl.current.read()].filter(Boolean).join("\n\n"));
      draftControl.current.writeCitations([...job.citations, ...draftControl.current.citations()]);
      window.setTimeout(() => composer.current?.focus(), 0);
    }
    return job;
  }
  const retryUnsent = useChatEvent((requestId: string) => {
    const job = outbox.current.get(requestId);
    if (job) void deliver(job);
  });
  const editUnsent = useChatEvent((requestId: string) => { unsend(requestId); });
  /** Discarding is undone from the toast, not confirmed first. */
  const discardUnsent = useChatEvent((requestId: string) => {
    const job = unsend(requestId, false);
    if (!job) return;
    toast("Message discarded.", { action: { label: "Undo", onClick: () => restoreUnsent(job) } });
  });
  const unsentActions = (item: Pending) => item.failed ? {
    failed: { ...item.failed, offline: connection !== "connected" }, requestId: item.requestId, onRetry: retryUnsent, onEdit: editUnsent, onDiscard: discardUnsent,
  } : {};
  function restoreUnsent(job: OutboxJob) {
    outbox.current.set(job.requestId, job);
    void saveOutboxJob(job);
    setPending(items => items.some(item => item.requestId === job.requestId) ? items : [...items, {
      id: job.chatId as ChatId | null, scope: job.scope, requestId: job.requestId, correlated: true, text: embed ? embed.shape("user", job.text) : job.text, baselineCount: 0, createdAt: job.createdAt,
      attachments: job.files.map(file => ({ url: URL.createObjectURL(file), fileName: file.name, contentType: file.type || "application/octet-stream" })),
      duringReply: false, ...(job.mode === "queue" ? { queued: true } : {}), delivery: { stage: "failed" },
      failed: { error: job.error ?? "Not sent: the page closed before Perry confirmed it.", retryable: job.retryable ?? true },
    }]);
  }
  // What was not sent when the page last closed comes back into its chat, and goes again once Perry is reachable.
  const outboxLoaded = useRef(false);
  const [outboxRevision, setOutboxRevision] = useState(0);
  useEffect(() => {
    let live = true;
    void loadOutbox().then((jobs) => {
      if (!live) return;
      outboxLoaded.current = true;
      for (const job of jobs.sort((a, b) => a.createdAt - b.createdAt)) if (!outbox.current.has(job.requestId)) restoreUnsent({ ...job, error: job.error ?? "Not sent: the page closed before Perry confirmed it.", retryable: job.retryable ?? true });
      setOutboxRevision(value => value + 1);
    });
    return () => { live = false; };
  }, []);
  // Back online (or loaded with unsent messages), each that may go by itself goes again, one at a time, oldest first.
  useEffect(() => {
    if (connection !== "connected" || !outboxLoaded.current) return;
    let live = true;
    void (async () => {
      for (const job of [...outbox.current.values()].sort((a, b) => a.createdAt - b.createdAt)) {
        // One discarded or taken back to edit while the round ran is no longer in the outbox, and is not sent.
        if (!live || !job.error || !job.retryable || outbox.current.get(job.requestId) !== job) continue;
        // Perry out of reach again stops the round; one message refused for itself does not hold back the rest.
        if (!await deliver(job) && job.retryable) break;
      }
    })();
    return () => { live = false; };
  }, [connection, outboxRevision]);

  /** Regenerate from an assistant reply, or resend one of your messages with new text. */
  async function rewind(messageId: string, edit?: MessageEdit) {
    if (!selectedId || busy || waiting) {
      if (edit) throw new Error("Finish or stop the current reply before saving.");
      return;
    }
    const index = messages.findIndex((message) => message.id === messageId);
    const source = [...messages.slice(0, index + 1)].reverse().find((message) => message.role === "user");
    const shown = edit?.text ?? source?.text ?? "";
    setBusy(true); setError("");
    // The copy being replaced is removed before the new one is listed, so it is not part of the baseline.
    const entry: Pending = {
      id: selectedId, scope: draftScope, requestId: randomUUID(), text: shown, attachments: source?.attachments ?? [], duringReply: false, delivery: { stage: "sending" }, createdAt: Date.now(),
      baselineCount: messages.filter((message) => message.role === "user" && message.text === shown).length - (source?.text === shown ? 1 : 0),
    };
    try {
      if (!edit) setPending((items) => [...items, entry]);
      await rewindChat({ key: dashboardKey, id: selectedId, messageId, ...edit });
    } catch (cause) {
      setPending((items) => items.filter((item) => item.requestId !== entry.requestId));
      if (edit) throw cause;
      fail(cause);
    } finally {
      setBusy(false);
    }
  }

  async function branch(messageId: string) {
    if (!selectedId || busy) return;
    setBusy(true); setError("");
    try {
      const id = await branchChat({ key: dashboardKey, id: selectedId, messageId });
      router.push(`/chat/${id}`);
      toast.success("Branched into a new chat.");
    } catch (cause) {
      fail(cause);
    } finally {
      setBusy(false);
    }
  }

  const editRow = useChatEvent((message: ChatMessage) => { setVoiceSession(null); setEditing(message); });
  const regenerateRow = useChatEvent((message: ChatMessage) => { void rewind(message.id); });
  const branchRow = useChatEvent((message: ChatMessage) => { void branch(message.id); });
  const noteRow = useChatEvent((message: ChatMessage) => { void saveAsNote(message.id); });
  const reactRow = useChatEvent(async (message: ChatMessage, emoji: string) => {
    if (selectedId) await setReaction({ key: dashboardKey, conversationId: selectedId, messageId: message.id as Id<"agentMessages">, emoji });
  });
  const stop = () => {
    const submission = submitting.current?.scope === draftScope ? submitting.current : null;
    submission?.controller.abort("stop");
    const id = selectedId ?? submission?.id;
    if (id) void stopChat({ key: dashboardKey, id }).catch(fail);
  };
  // Escape stops the reply from anywhere in the chat that is not typing or inside a menu or dialog (the composer
  // takes its own Escape first: composer.tsx).
  const stopOnEscape = useChatEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || !selectedId || !waiting || editing) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=dialog], [role=menu], [role=listbox], [data-popup-open]")) return;
    stop();
  });
  useEffect(() => {
    document.addEventListener("keydown", stopOnEscape);
    return () => document.removeEventListener("keydown", stopOnEscape);
  }, [stopOnEscape]);
  /** A queued message's words, into the composer to be changed; what was being written there comes back after. */
  const startQueueEdit = (item: UpNextItem & { queued: NonNullable<UpNextItem["queued"]> }) => {
    if (!selectedId) return;
    setVoiceSession(null);
    setQueueEdit({ id: item.queued.id, conversationId: item.queued.conversationId, stash: draftControl.current?.read() ?? "" });
    setDraft(item.text); setError("");
    window.setTimeout(() => composer.current?.focus(), 0);
  };
  const endQueueEdit = () => {
    if (queueEdit) setDraft(queueEdit.stash);
    setQueueEdit(null);
    window.setTimeout(() => composer.current?.focus(), 0);
  };
  async function saveQueueEdit(text: string) {
    if (!queueEdit || busy) return;
    setBusy(true); setError("");
    try {
      if (await editQueued({ key: dashboardKey, conversationId: queueEdit.conversationId, id: queueEdit.id, text })) { composer.current?.endDictation(); endQueueEdit(); }
      else {
        setQueueEdit(null);
        setError("That message started before your edit was saved. Your words are still in the composer.");
      }
    } catch (cause) {
      fail(cause);
    } finally {
      setBusy(false);
    }
  }
  // What the chat is doing now, at the end of the timeline, after the reply and before what is queued (thread-now.tsx).
  const nowLines: NowLine[] = [
    ...(chat?.waiting ? [{
      id: "reset-wait", icon: <ClockIcon />, title: chat.waiting.why, tone: "warning" as const, announce: true, data: { "data-reset-wait": true },
      actions: <NowAction onClick={stop}>Stop this reply</NowAction>,
    }] : []),
    ...(chat?.unresponsive && waiting ? [{
      id: "unresponsive", icon: <UnplugIcon />, title: "Your computer is unresponsive", detail: "Reconnect the computer to continue, or stop this reply.", tone: "warning" as const, announce: true, data: { "data-turn-health": "unresponsive" },
      actions: <NowAction onClick={stop}>Stop this reply</NowAction>,
    }] : []),
    // Over, it is said until the next reply starts, so it never sits below a reply that came after it.
    ...(compacting && (compacting.status === "running" || (!liveWork && lastReply < (compacting.finishedAt ?? 0))) ? [{
      id: "compaction", icon: <Minimize2Icon />, data: { "data-compaction": compacting.status },
      ...(compacting.status === "running" ? { title: "Compacting context", live: true }
        : compacting.status === "ok" ? { title: "Context compacted", detail: `${assistant} works from a summary of this chat now; the messages are unchanged` }
          : { title: "Couldn't compact the context", detail: "The messages are still here.", tone: "error" as const, announce: true, actions: <NowAction onClick={() => void runCommand("/compact")}>Retry</NowAction> }),
    }] : []),
  ];
  // Only what is in the history can be regenerated, edited or branched from.
  const saved = messages.filter((message) => !message.pending);
  const lastSent = [...saved].reverse().find((message) => message.role === "user");
  // Never one before a task's update: going back to it would drop the update.
  const lastUser = lastSent?.taskUpdate ? undefined : lastSent;
  const lastMessage = saved.at(-1);
  const runRows = useMemo(() => {
    const last = new Map<string | undefined, string>();
    const prompt = new Map<string | undefined, string>();
    for (const message of messages) {
      last.set(message.runId, message.id);
      // Going back to a message removes all after it: none before a task's update can be retried.
      if (message.taskUpdate) prompt.clear();
      else if (message.role === "user" && !prompt.has(message.runId)) prompt.set(message.runId, message.id);
    }
    return { last, prompt };
  }, [messages]);
  const loading = Boolean(selectedId) && (chat === undefined || messageStatus === "LoadingFirstPage");
  // New rows ease in; what was there when the chat opened, a message turning from sent to saved, and the reply turning
  // from streamed to saved do not, and nothing moves per streamed word. Decided once per row, so it never restarts.
  const rowMotion = useRef<{ scope: string | null; ready: boolean; live: boolean; known: Map<string, boolean> }>({ scope: null, ready: false, live: false, known: new Map() });
  if (rowMotion.current.scope !== selectedId) rowMotion.current = { scope: selectedId, ready: false, live: false, known: new Map() };
  const hadLive = rowMotion.current.live;
  rowMotion.current.live = timeline.some((entry) => "live" in entry);
  // Rows loaded but not mounted yet (above the window or below it) are not new when they are mounted: they come in without easing.
  const markKnown = (index: number) => { if (!rowMotion.current.known.has(conversation[index]!.id)) rowMotion.current.known.set(conversation[index]!.id, false); };
  for (let index = 0; index < shownFrom; index++) markKnown(index);
  for (let index = savedRows - belowRows; index < savedRows; index++) markKnown(index);
  const enters = (key: string, quiet = false) => {
    const motion = rowMotion.current;
    let value = motion.known.get(key);
    if (value === undefined) { value = motion.ready && !quiet; motion.known.set(key, value); }
    return value;
  };
  /** A turn's row eases in as the reply's did when it started (`live`), and never again when its key changes to the turn's. */
  const turnEnters = (turn: string, live: string) => {
    const motion = rowMotion.current;
    let value = motion.known.get(turn);
    if (value === undefined) { value = motion.known.has(live) ? false : enters(live); motion.known.set(turn, value); }
    return value;
  };
  // Each key once per render: a turn's key already given (it can't be, but a duplicate key would lose a row) is not used again.
  const rowKeys = new Set<string>();
  const rowKey = (key: string) => rowKeys.has(key) ? undefined : (rowKeys.add(key), key);
  useEffect(() => { if (!loading) rowMotion.current.ready = true; });
  const detailsUnavailable = agentQuery.unavailable || limitQuery.unavailable || runQuery.unavailable || answerQuery.unavailable
    || computerQuery.unavailable || modelQuery.unavailable || fileQuery.unavailable;
  const title = summary?.title ?? (selectedId ? chat?.title ?? "" : "New chat");
  // A Telegram or WhatsApp chat: written in here too, but what is on the phone cannot be taken back.
  const app = chat && chat.channel !== "web" ? APPS[chat.channel] : null;
  const project = selectedId ? chat?.project : newIn ? { id: newIn.id, name: newIn.name } : undefined;

  if (selectedId && chat === null) return <>
    {embed ? embed.header : <TopBar />}
    <EmptyState mascot title="This chat isn't here" action={<Button size="sm" nativeButton={false} render={<Link href="/chat" />}>New chat</Button>}>
      It may have been deleted or may still be syncing to this computer.
    </EmptyState>
  </>;

  return (
    // An agent clicked anywhere in the chat opens in its panel; someone else's chat has no panel, and its agents stay links.
    <OpenAgent.Provider value={ownerChatReady ? openAgent : null}>
    <div className={cn("relative flex min-h-0 overflow-hidden", embed ? "h-full" : "h-dvh")}>
    {!summary?.isAgent && !chat?.contact && !queueEdit && <SelectionCite key={selectedId ?? "new"} container={scroller} onCite={(text) => { draftControl.current?.cite(text); composer.current?.focus(); }} />}
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
      {editing && selectedId && <MessageEditor key={editing.id} message={editing} assistant={assistant} waiting={waiting}
        onClose={() => setEditing(null)} onSave={(edit) => rewind(editing.id, edit)}
        onStop={() => stopChat({ key: dashboardKey, id: selectedId })}
        onUpload={async (file, requestId, uploadId) => {
          const stored = await store(file, uploadId);
          const contentType = file.type || "application/octet-stream";
          const id = await registerAttachment({ key: dashboardKey, conversationId: selectedId, messageKey: requestId, editOf: editing.id,
            ...stored, fileName: file.name, contentType, size: file.size });
          return { id, url: `/api/media/${id}`, fileName: file.name, contentType };
        }} />}

      {embed ? embed.header : <TopBar actions={<>
        {(!selectedId || ownerChatReady) && <ChatPanelToggle panel={panel} />}
        {selectedId && summary && !summary.isAgent && <SettleButton chat={summary} />}
        {selectedId && summary ? (
        <ChatMenu
          pinned={summary.pinned}
          onPin={() => void setPinned({ key: dashboardKey, id: summary.id, pinned: !summary.pinned }).catch(fail)}
          onRename={() => setRenaming(true)}
          onCopyId={() => void copyText(summary.id).then(() => toast.success("Session ID copied."), fail)}
          activityHref={`/settings/activity?session=${summary.id}`}
          onDelete={summary.channel === "web" ? () => setRemoving(true) : undefined}
          onSaveNote={() => void saveAsNote()}
          move={summary.channel === "web" ? <MoveToProject chat={summary} onNewProject={() => setCreatingProject(true)} /> : null}
        />
      ) : null}</>}>
        {/* A project's chat says which, and leads to the project's page. */}
        {project && <>
          <Link href={`/projects/${project.id}`} className="flex min-w-0 shrink items-center gap-1.5 truncate text-muted-foreground hover:text-foreground">
            <FolderIcon className="size-4 shrink-0" aria-hidden /><span className="truncate">{project.name}</span>
          </Link>
          <span className="text-muted-foreground/60" aria-hidden>/</span>
        </>}
        {parent && summary?.isAgent && <>
          <Link href={`/chat/${parent.id}`} className="min-w-0 truncate text-sm text-muted-foreground hover:text-foreground">{parent.title}</Link>
          <span className="text-muted-foreground/60" aria-hidden>/</span>
        </>}
        {chat && (summary?.isAgent ? <ProviderIcon engine={summary.engine ?? chat.engine} aria-hidden /> : <ChannelIcon channel={chat.channel} />)}
        <h1 className={cn("min-w-0 truncate text-sm font-medium", summary?.naming && "shimmer motion-reduce:shimmer-none")} aria-busy={summary?.naming || undefined}>{title}</h1>
        {summary && <StatusIndicator status={summary.status} since={workingSince} queued={waitingForSlot} className="shrink-0" />}
        {parent && !summary?.isAgent && (
          <Link href={`/chat/${parent.id}`} className="hidden min-w-0 items-center gap-1 truncate text-xs text-muted-foreground hover:text-foreground sm:flex">
            <GitBranchIcon className="size-3 shrink-0" />from {parent.title}
          </Link>
        )}
      </TopBar>}

      <div className={cn("flex min-h-0 flex-1 flex-col", !selectedId && "justify-center-safe overflow-y-auto")}>
      <div className={cn("relative flex min-h-0 flex-col", selectedId ? "flex-1" : "shrink-0")}>
      <div ref={scroller} onScroll={onScroll} className={cn("relative min-h-0 [scrollbar-gutter:stable]", selectedId ? "flex-1 overflow-y-auto" : "shrink-0")} id={embed ? undefined : "content"} tabIndex={-1} onClickCapture={embed?.onClickCapture}>
        <div className={cn("mx-auto flex w-full max-w-3xl flex-col px-4 sm:px-6", selectedId && "min-h-full")}>
          {detailsUnavailable && <p className="mt-4 text-sm text-muted-foreground" role="status">Some chat details are temporarily unavailable.</p>}
          {selectedId && summary && <SettledNotice chat={summary} />}
          {!selectedId ? shownPending.length > 0 ? (
            <div className="flex flex-col gap-4 py-6">
              {shownPending.filter(item => !item.queued || item.failed).map(item => <PendingRow key={item.requestId} text={item.text} attachments={item.attachments} skills={skillNames} delivery={item.delivery}
                replyingTo={replyHead?.row === `pending:${item.requestId}`} {...unsentActions(item)} />)}
              {/* No chat yet, so nothing streams: the reply's working row until the chat is made and opens. */}
              {replyHead && <ReplyInProgress since={replySince} stage={replyHead.delivery} engine={engine} />}
            </div>
          ) : live ? null : embed ? <p className="py-6 text-center text-sm text-muted-foreground text-balance">{embed.empty}</p> : (
            <div className="flex flex-col items-center gap-2 py-6 text-center">
              <p className="text-sm text-muted-foreground">{greeting(status?.displayName)}</p>
              <h2 className="text-2xl font-semibold tracking-tight text-balance">{project ? `What should we work on in ${project.name}?` : first ? "What’s first?" : "What would you like to get done?"}</h2>
              {!project && !first && <NewsLine />}
            </div>
          ) : (
            <ChatFiles.Provider value={chatFiles ?? NO_FILES}>
            <div className="flex flex-col gap-4 pt-6 pb-10" aria-busy={loading || undefined}>
              {parent && summary?.isAgent && <div className="flex items-center gap-3 text-xs text-muted-foreground"><span className="h-px flex-1 bg-border/50" /><Link className="flex min-h-11 min-w-0 touch-manipulation items-center gap-2 rounded-full border border-border/50 px-3 py-1.5 hover:text-foreground" href={`/chat/${parent.id}`}><BotIcon className="size-3.5 shrink-0" /><span className="truncate">Subagent of {"\u00b7"} {parent.title}</span></Link><span className="h-px flex-1 bg-border/50" /></div>}
              {loading && <ConversationSkeleton />}
              {(messageStatus === "CanLoadMore" || hiddenRows > 0) && !filling && messageStatus !== "LoadingMore" && (
                <div className="flex justify-center">
                  <Button variant="outline" size="sm" onClick={loadEarlier}>
                    Load earlier messages
                  </Button>
                </div>
              )}
              {messageStatus === "LoadingMore" && <p className="text-center text-sm text-muted-foreground" role="status">Loading earlier messages…</p>}
              {shownTimeline.map((entry) => {
                // The reply on its way and the saved reply it becomes are one row, under its turn's key (rowKey), in the
                // same places of the same parents: React keeps what it drew (ReplyRow). Until its run is known the row is
                // under the chat's live key, and is drawn again once under the turn's, before it has words to speak of.
                if ("live" in entry) {
                  const turn = liveWork && rowKey(`turn:${liveWork.runId}`);
                  return <Fragment key={turn ?? entry.key}>
                  <Enter on={turn ? turnEnters(turn, entry.key) : enters(entry.key)}>
                  <>
                  {chat?.taskPlan && chat.taskPlan.plan.length > 0 && <PlanChecklist steps={chat.taskPlan.plan} active={["queued", "running", "blocked"].includes(chat.taskPlan.status)} running={chat.isRunning && chat.taskPlan.status === "running"} />}
                  {chat?.screenshot && <AttachmentList attachments={[chat.screenshot]} />}
                  </>
                  <ReplyRow assistant={assistant} live={{
                    conversationId: selectedId, onContentChange: followLiveReply, workFrom: entry.from,
                    work: liveWork, agents: agentsForWork(agents, liveWork), approving: here.length > 0, unresponsive: chat?.unresponsive, waitingForSlot,
                    since: waitingForSlot ? sentAt : replySince, stage: replyHead?.delivery, engine,
                  }} />
                  {here.map((approval) => <LiveApproval key={approval.id} approval={approval} />)}
                  </Enter>
                  </Fragment>;
                }
                if ("work" in entry) return <RunSteps key={entry.key} runIds={entry.work.runIds} live={entry.work.status === "running"}
                  held={here.length > 0} unresponsive={Boolean(chat?.unresponsive)} from={entry.from} before={entry.before} agents={agentsForWork(agents, entry.work)} />;
                if ("artifact" in entry) return <InteractiveAnswer key={entry.key} artifact={entry.artifact} />;
                if ("pending" in entry) return <Enter key={entry.key} on={enters(entry.key)}><PendingRow text={entry.pending.text} attachments={entry.pending.attachments} skills={skillNames} delivery={entry.pending.delivery} replyingTo={replyHead?.row === entry.key}
                  {...unsentActions(entry.pending)} /></Enter>;
                const { message } = entry;
                const quiet = message.role === "assistant" ? hadLive : Boolean(message.attachmentKey && rowMotion.current.known.has(`pending:${message.attachmentKey}`));
                const work = rowWork.get(message.id);
                // A reply that streamed here keeps its turn's key, and the row it was drawn in.
                const turn = message.role === "assistant" && work && rowMotion.current.known.has(`turn:${work.runId}`) ? rowKey(`turn:${work.runId}`) : undefined;
                const Row = message.role === "assistant" ? ReplyRow : MessageRow;
                // A reply mounted by a step above the first row on the page is out of view: skipped until it comes near.
                const away = message.role === "assistant" && topIndex > shownFrom && entering.has(message.id);
                return <Fragment key={turn ?? entry.key}>
                <Enter on={turn ? turnEnters(turn, entry.key) : enters(entry.key, quiet)}>
                {null}
                <Row
                  message={message}
                  away={away}
                  work={work}
                  agents={rowAgents.get(message.id)}
                  assistant={assistant}
                  latest={message.id === lastMessage?.id}
                  canEdit={!app && !summary?.isAgent && !embed}
                  canRegenerate={message.id === lastMessage?.id && !waiting && !app && !summary?.isAgent}
                  canBranch={!app && !summary?.isAgent}
                  replyingTo={replyHead?.row === message.id}
                  busy={busy}
                  skills={skillNames}
                  onEdit={editRow}
                  onRegenerate={regenerateRow}
                  onBranch={branchRow}
                  onSaveNote={noteRow}
                  onReact={!app ? reactRow : undefined}
                />
                {null}
                </Enter>
                {message.failure?.error === "Stopped before it finished." && (message.role === "assistant" || message.runId !== chat?.lastErrorRunId) && runRows.last.get(message.runId!) === message.id && <Interrupted busy={busy || waiting}
                  onRetry={!app && !waiting && runRows.prompt.get(message.runId!) ? () => { const prompt = runRows.prompt.get(message.runId!); if (prompt) void rewind(prompt); } : undefined} />}
                {message.failure && message.failure.error !== "Stopped before it finished." && runRows.last.get(message.runId!) === message.id && <TurnError
                  {...message.failure}
                  busy={busy || waiting}
                  onRetry={!app && !waiting && runRows.prompt.get(message.runId!)
                    ? () => { const prompt = runRows.prompt.get(message.runId!); if (prompt) void rewind(prompt); }
                    : undefined}
                />}
                </Fragment>
              })}
              {/* Newer rows wait below the window: what follows them (the reply on its way, the chat's state now) waits too. */}
              {belowRows > 0 ? <NewerRows scroller={scroller} waiting={belowRows} onShow={loadNewer} /> : <>
              {!replying && chat?.taskPlan && chat.taskPlan.plan.length > 0 && <PlanChecklist steps={chat.taskPlan.plan} active={["queued", "running", "blocked"].includes(chat.taskPlan.status)} running={chat.isRunning && chat.taskPlan.status === "running"} />}
              {!replying && here.map((approval) => <LiveApproval key={approval.id} approval={approval} />)}
              {failedWork && (failedWork.stepCount > 0 || !failedWork.stopped) && !waiting && !liveWork && <div data-role="assistant"><WorkSummary work={failedWork} state="failed" agents={agentsForWork(agents, failedWork)} /></div>}
              {chat?.lastError === "Stopped before it finished." && !chat.isRunning && !waiting && !messages.some((message) => message.role === "assistant" && message.failure?.error === chat.lastError && message.runId === chat.lastErrorRunId) && <Interrupted detail={failedWork?.stepCount ? undefined : "before any work finished"} busy={busy}
                onRetry={lastUser && !app ? () => void rewind(lastUser.id) : undefined} />}
              {chat?.lastError && chat.lastError !== "Stopped before it finished." && !chat.isRunning && !waiting && !messages.some((message) => message.failure && message.runId === chat.lastErrorRunId) && (
                <TurnError error={chat.lastError} errorCode={chat.lastErrorCode} busy={busy}
                  onRetry={lastUser && !app ? () => void rewind(lastUser.id) : undefined} />
              )}
              {/* Past and now: what the chat is doing. What waits its turn is on the composer (UpNext). */}
              <ThreadNow lines={nowLines} />
              </>}
            </div>
            </ChatFiles.Provider>
          )}
        </div>
      </div>
      {selectedId && <TimelineMinimap key={selectedId} scroller={scroller} messages={mounted} onNavigate={releaseScroll} />}
      </div>

      <div className="relative shrink-0 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-6">
        {selectedId && ownerChatReady && <NativeQuestions conversationId={selectedId} />}
        {!atBottom && selectedId && (
          <div className="pointer-events-none absolute inset-x-0 -top-12 flex justify-center">
            <Button variant="outline" size="sm" className="pointer-events-auto rounded-full bg-background shadow-md" onClick={jumpToEnd}>
              {/* It names what goes on below: "Jump to latest · Working". The queue is on the composer, in sight already. */}
              <ArrowDownIcon />{["Jump to latest", here.length ? "Needs your review" : replying ? "Working" : ""].filter(Boolean).join(" · ")}
            </Button>
          </div>
        )}
        <div className="mx-auto w-full max-w-3xl">
          <p className="sr-only" role="status" aria-live="polite">{chat?.waiting?.why ?? ""}</p>
          <ChatAnnouncer chatId={selectedId ?? null} status={summary?.status} />
          {summary?.taskId && ownerChatReady && <TaskBar key={summary.taskId} taskId={summary.taskId} />}
          {summary?.isAgent && parent ? <><div className="flex flex-wrap items-center gap-3 rounded-2xl border border-border/50 bg-muted/30 px-4 py-3 text-sm" data-agent-bar>
            <BotIcon className="size-4 text-muted-foreground" /><span className="font-medium">{model || (engine ? ENGINE_LABELS[engine] : "")}</span><span className="text-muted-foreground">{effort}</span>
            <span className="flex-1 text-muted-foreground"><AgentStatus agent={summary.agent} /></span><span className="text-xs text-muted-foreground">Runs on its own</span>
            <Link href={`/chat/${parent.id}`} className="inline-flex min-h-11 touch-manipulation items-center gap-1.5 rounded-md px-2 font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"><ArrowUpLeftIcon className="size-4" />Open parent</Link>
          </div>
          {/* No box here, but a stalled agent has the same causes. */}
          <ComposerStatus assistant={assistant} offline={offline} updating={updating} chooseEngine={false} connections={false} />
          </> : <ComposerDraft ref={draftControl} refreshSkills={refreshSkills} storageKey={`perry.prompt.${paramId ?? (inProject ? `project.${inProject}` : "new")}`}>{({ draft, setDraft, citations, setCitations, before, setBefore }) => {
            // Slash commands: past a command's name, the suggestions are its choices.
            const typedModel = parseModelCommand(draft);
            const typedThink = parseThinkCommand(draft);
            const typedAccess = parseAccessCommand(draft);
            const choosing = /^\/(?:(?:set\s+)?model|think|access)\s/i.test(draft);
            const choices = (options: Array<{ value: string; label: string; hint: string }>, typed: string | undefined, command: string): Suggestion[] =>
              options.filter((option) => !typed || option.value.startsWith(typed)).map((option) => ({
                key: option.value, label: option.label, hint: option.hint, apply: () => void runCommand(`${command} ${option.value}`),
              }));
            // Skills: a $ starts one's name where the caret is, and picking one puts "$name " there.
            const mention = draft.startsWith("/") ? null : typingSkill(before ?? draft);
            function pickSkill(name: string) {
              if (!mention || !composer.current) return;
              // The rest of a name the caret was inside is replaced too, and the space after it, which "$name " brings back.
              const rest = composer.current.around().after.match(/^[a-z0-9-]* ?/)?.[0] ?? "";
              composer.current.replaceAroundCaret(mention.typed.length + 1, rest.length, `$${name} `);
            }
            const skillSuggestions: Suggestion[] = !mention ? [] : (skills ?? [])
              .filter((skill) => !skill.problem && skill.name.includes(mention.typed))
              .sort((a, b) => Number(b.name.startsWith(mention.typed)) - Number(a.name.startsWith(mention.typed)))
              .map((skill) => ({ key: skill.folder, label: `$${skill.name}`, hint: skill.description, typed: skill.name === mention.typed, apply: () => pickSkill(skill.name) }));

            const suggestions: Suggestion[] = !draft.startsWith("/")
              ? skillSuggestions
              : typedModel && choosing
                ? (typedModel.name ? findModel(models ?? [], typedModel.name, engine).matches : models ?? []).map((item) => {
                    const key = modelKey(item.engine, item.id);
                    const current = item.engine === engine && item.id === model;
                    return {
                      key, label: item.name, hint: `${key}${current ? " · current" : ""}${item.isDefault ? " · default" : ""}`,
                      apply: () => void runCommand(`/model ${key}`),
                    };
                  })
                : typedThink && choosing
                  ? choices([
                      { value: "default", label: "Default", hint: `${modelInfo?.defaultEffort ?? "the model's own"}${effort ? "" : " · current"}` },
                      ...efforts.map((level) => ({ value: level, label: levelName(level), hint: `${level}${level === effort ? " · current" : ""}` })),
                    ], typedThink.level, "/think")
                  : typedAccess && choosing
                    ? choices(ACCESSES.map((mode) => ({ value: mode, label: ACCESS_LABELS[mode], hint: `${ACCESS_HINTS[mode]}${mode === access ? " · current" : ""}` })), typedAccess.mode, "/access")
                    : COMMANDS.filter((item) => item.command.startsWith(draft.trim().toLowerCase()) && draft.trim().length <= item.command.length).map((item) => ({
                        key: item.command, label: item.command, hint: item.hint,
                        apply: () => { setDraft(["/stop", "/compact", "/reset", "/pause", "/resume"].includes(item.command) ? item.command : `${item.command} `); composer.current?.focus(); },
                      }));
            const completing = skillSuggestions.length
              ? "skill" as const
              : draft.startsWith("/") && !choosing
                ? "command" as const
                : choosing && !typedModel && suggestions.length > 0 && !suggestions.some((item) => item.key === (typedThink?.level ?? typedAccess?.mode))
                  ? "choice" as const
                  : null;


          return chat?.contact ? (<>
            <div className="flex items-start gap-3 px-1 pb-1 text-sm text-muted-foreground" role="note">
              {chat.contact.avatar && <PersonAvatar avatar={chat.contact.avatar} className="size-8" />}
              <div className="min-w-0">
                <p className="font-medium text-foreground">{assistant}&apos;s chat with {chat.contact.name}{chat.contact.group ? " (a group)" : ""}</p>
                <p className="mt-1 text-pretty">
                  Read only: what you write would reach them. Ask in your own chat to tell them something.
                  {" "}<Link href={`/settings/people/${chat.contact.id}`} className="link">What {assistant} may share</Link>
                </p>
              </div>
            </div>
            <ComposerStatus assistant={assistant} offline={offline} updating={updating} chooseEngine={false} connections={false} />
          </>) : (<>
          <Composer
            ref={composer}
            assistant={assistant}
            scope={draftScope}
            followUp={lastMessage?.role === "assistant" && !lastMessage.failure && chat?.followUp?.runId === lastMessage.runId ? chat?.followUp : undefined}
            onLive={!app && !queueEdit && !paused && connection === "connected" && !summary?.isAgent ? () => setVoiceSession({ scope: draftScope }) : undefined}
            voiceOnly={!!live && !voiceSession.typing}
            live={live && !app && !queueEdit ? options => <PerryLive
              options={options} typing={!!voiceSession.typing}
              onTyping={() => setVoiceSession(current => current && { ...current, typing: !current.typing })}
              onStop={selectedId ? stop : undefined}
              chatId={selectedId} messages={messages} waiting={waiting || replying} approvalId={here[0]?.id} access={access}
              busy={busy || connection !== "connected" || changingComputer || Boolean(uploading) || Boolean(selectedId ? !chat : voiceSession.created || defaultAccess === undefined)}
              engine={engine ?? defaultEngine ?? undefined} model={modelInfo} models={models} onModel={applyModel}
              onSend={sendSpeech} onEnd={() => setVoiceSession(null)} /> : undefined}
            draft={draft}
            citations={queueEdit ? [] : citations}
            onCitationsChange={setCitations}
            onDraftChange={setDraft}
            onCaret={setBefore}
            onSubmit={() => void (queueEdit ? saveQueueEdit(draft) : submit(draft))}
            onQueue={() => void submit(draft, "queue")}
            editingQueued={queueEdit ? { onCancel: endQueueEdit } : undefined}
            onStop={selectedId ? stop : undefined}
            onEditLast={selectedId && !embed && lastUser && !app && !summary?.isAgent && !waiting && !busy ? () => editRow(lastUser) : undefined}
            waiting={waiting || Boolean(uploading)}
            busy={busy || changingComputer || Boolean(selectedId && chat === undefined)}
            uploading={uploading}
            files={files}
            onAddFiles={addFiles}
            onRemoveFile={(file) => setFiles((items) => items.filter((item) => item !== file))}
            suggestions={citations.length && !queueEdit ? [] : suggestions}
            suggesting={mention ? "Skills" : "Commands"}
            completing={completing}
            pickers={{
              models, model: engine && model ? modelKey(engine, model) : undefined, onModel: applyModel, modelInfo, effort, onEffort: applyEffort, access, onAccess: applyAccess,
              accessDisabled: selectedId ? chat === undefined : defaultAccess === undefined,
              computer: showComputers ? {
                items: [...(!selectedId ? [{ id: "auto", name: "Automatic" }] : []), ...computers.map(item => ({ id: item.id, name: item.name, unavailable: !item.online ? "Offline" : item.engines.length ? undefined : "Engine unavailable" }))],
                value: currentComputer ?? (!selectedId ? "auto" : undefined),
                disabled: waiting || busy || changingComputer || Boolean(queueEdit),
                onChange: (id) => void applyComputer(id),
              } : undefined,
            }}
            above={<>
              {error && <ComposerNote tone="error" onDismiss={() => setError("")}>{error}</ComposerNote>}
              {notice && <ComposerNote tone="info" onDismiss={() => setNotice("")}>{notice}</ComposerNote>}
              {chat?.moved && movedSeen !== chat.moved.at && (chat.moved.to ?? chat.engine) && (
                <ComposerNote tone="warning" onDismiss={() => setMovedSeen(chat.moved!.at)}>
                  <span className="font-medium">Moved to {ENGINE_LABELS[(chat.moved.to ?? chat.engine)!]}.</span> {chat.moved.why}.{" "}
                  {/* A chat that follows the default goes back by itself; one on an engine of its own, when the owner says. */}
                  {chat.moved.to ? `It goes back to ${ENGINE_LABELS[chat.moved.from]} once that has room.` : `Pick a ${ENGINE_LABELS[chat.moved.from]} model to move it back.`}
                </ComposerNote>
              )}
              {/* Last, so the queued messages sit on the box they were typed in. Keyed per chat: its "show all" and drag reset. */}
              {selectedId && <UpNext key={selectedId} items={upNext} editing={queueEdit?.id ?? null} onEdit={startQueueEdit} onCancelEdit={endQueueEdit} />}
            </>}
          />
          <ComposerStatus assistant={assistant} offline={offline} updating={updating} limit={limit} chooseEngine={noEngine} connections={!embed} keepHint={Boolean(app)}>
            {!live && <p className="mt-2 text-center text-xs text-muted-foreground">
              {app
                ? <>Your {app} chat. What you write here, and {assistant}&apos;s reply, also go to {app}.</>
                : <>Type <Kbd className="font-mono">/</Kbd> for commands, <Kbd className="font-mono">$</Kbd> for skills.</>}
            </p>}
          </ComposerStatus>
          {!live && !selectedId && !embed && suggested !== undefined && (
            <div className={cn("mt-3 flex flex-wrap justify-center gap-1.5", (Boolean(draft) || files.length > 0) && "invisible")} aria-hidden={Boolean(draft) || files.length > 0}>
              {(suggested.length ? suggested : STARTERS).map((text, index) => (
                // Straight after the welcome page the chips arrive in an uneven wave, once; each delay is its own.
                <Button key={`${index}:${text}`} variant="outline" className={cn("h-7 rounded-full px-3 text-xs font-normal text-muted-foreground/80 hover:text-foreground", first && "onb-wave")} style={first ? { "--d": `${180 + index * 45 - index * index * 5}ms` } as React.CSSProperties : undefined} onClick={() => { setDraft(text); composer.current?.focus(); }}>
                  {text}
                </Button>
              ))}
            </div>
          )}
          </>);
          }}</ComposerDraft>}
        </div>
      </div>
      </div>

    </div>
      {!embed && (!selectedId || ownerChatReady) && <ChatPanel panel={panel} conversationId={selectedId} project={project} browserRun={browserRun}
        details={{ engine, model, effort, access, status: summary?.status, project, context: chat?.context, usage: engineUsage }} />}
      {summary && <RenameDialog chat={renaming ? summary : null} onClose={() => setRenaming(false)} />}
      {summary && <DeleteDialog chat={removing ? summary : null} onClose={() => setRemoving(false)} />}
      {summary && <NewProjectDialog open={creatingProject} chat={summary.id} onClose={() => setCreatingProject(false)} />}
    </div>
    </OpenAgent.Provider>
  );
}

function ChatMenu({ pinned, onPin, onRename, onCopyId, activityHref, onDelete, onSaveNote, move }: {
  pinned: boolean; onPin: () => void; onRename: () => void; onCopyId: () => void; activityHref: string; onDelete?: () => void; onSaveNote: () => void;
  /** Moving it into or out of a project, for a chat that can be in one. */
  move: ReactNode;
}) {
  const router = useRouter();
  return (
    <>
      <Button variant="ghost" size="icon-sm" className="text-muted-foreground md:hidden" aria-label="New chat" nativeButton={false} render={<Link href="/chat" />}>
        <SquarePenIcon />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Chat options" />}>
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuItem onClick={onPin}>{pinned ? <PinOffIcon /> : <PinIcon />}{pinned ? "Unpin" : "Pin"}</DropdownMenuItem>
          <DropdownMenuItem onClick={onRename}><PencilIcon />Rename</DropdownMenuItem>
          {move}
          <DropdownMenuItem onClick={onSaveNote}><FilePlusIcon />Save chat as note</DropdownMenuItem>
          <DropdownMenuItem onClick={() => router.push(activityHref)}><ActivityIcon />View activity</DropdownMenuItem>
          <DropdownMenuItem onClick={onCopyId}><CopyIcon />Copy session ID</DropdownMenuItem>
          {onDelete && <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={onDelete}><Trash2Icon />Delete</DropdownMenuItem>
          </>}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

/**
 * A row that eases in as it arrives (ease-out, a short rise and fade), or stays still where motion is reduced. `on`
 * never changes for a row, so the wrapper is there from its first render or never.
 */
/**
 * The bottom of a window of rows that is not the chat's end. Coming within NEWER_MARGIN_PX of it mounts the next newer
 * rows, so scrolling down reads on without a stop; the button is for keyboard and screen-reader readers. Observed again
 * each time the window moves (`waiting` changes), since a sentinel still in range after a move reports no change.
 */
function NewerRows({ scroller, waiting, onShow }: { scroller: RefObject<HTMLDivElement | null>; waiting: number; onShow: () => void }) {
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = sentinel.current, root = scroller.current;
    if (!element || !root || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) onShow(); }, { root, rootMargin: `0px 0px ${NEWER_MARGIN_PX}px 0px` });
    observer.observe(element);
    return () => observer.disconnect();
  }, [scroller, waiting, onShow]);
  return (
    <div ref={sentinel} className="flex justify-center">
      <Button variant="outline" size="sm" onClick={onShow}>Show newer messages</Button>
    </div>
  );
}

function Enter({ on, children }: { on: boolean; children: ReactNode }) {
  if (!on) return <>{children}</>;
  return <div data-enter className="flex min-w-0 flex-col gap-4 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-2 motion-safe:duration-200 motion-safe:ease-out">{children}</div>;
}

/**
 * The conversation while its first page loads: your messages and replies as they will sit, a bubble on the right and
 * lines across the column, at the timeline's own spacing, so nothing moves when they arrive.
 */
function ConversationSkeleton() {
  return (
    <div className="flex flex-col gap-4" role="status" aria-label="Loading the conversation" data-skeleton>
      {[["w-2/5", ["w-full", "w-11/12", "w-3/5"]], ["w-1/3", ["w-full", "w-4/5"]], ["w-1/2", ["w-full", "w-10/12", "w-full", "w-2/3"]]].map(([bubble, lines], index) => (
        <Fragment key={index}>
          <div className="flex justify-end"><Skeleton className={cn("h-11 max-w-[85%] rounded-3xl", bubble as string)} /></div>
          <div className="space-y-2.5 py-1">{(lines as string[]).map((width, line) => <Skeleton key={line} className={cn("h-4", width)} />)}</div>
        </Fragment>
      ))}
    </div>
  );
}
