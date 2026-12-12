"use client";

import Link from "next/link";
import { ArrowDownIcon, BotIcon, CornerLeftUpIcon, ListChecksIcon, MessageSquareIcon, MoreHorizontalIcon, PencilIcon, SquareIcon, SquareKanbanIcon } from "lucide-react";
import { Fragment, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useOptionalQuery, usePaginatedQuery, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import type { BoardThread, FeedItem, ThreadView } from "@/convex/board";
import type { ChatMessage } from "@/convex/dashboard";
import { modelOfRun, modelsOf } from "@/convex/lib/commands";
import { ENGINE_LABELS } from "@/convex/lib/engines";
import { isYesNo, askOf } from "@/convex/lib/plain";
import { PICKED_BY, routeLabel } from "@/convex/lib/routing";
import { boardLink } from "@/lib/board-links";
import { tickText } from "@/lib/format";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { LiveApproval } from "../../approval-card";
import { ActionButton, Clamp, TextTip } from "../../common";
import { ProviderIcon } from "../../provider-icon";
import { Answer, CompletionActions, MarkUpdateRead, noticeThread, type Notice } from "../../screens/board-actions";
import { AnswerButton, NeedQuestion, useAnswers, useCarryOut } from "../../screens/board-answers";
import { TaskDependenciesDialog } from "../../screens/work-forms";
import { StatusMark, type Tone } from "../../status-indicator";
import { TaskSteering } from "../../task-steering";
import { AgentLink, AgentRows, agentsForWork, OpenAgent, taskTab } from "../agents";
import { InteractiveAnswer } from "../interactive-answer";
import { LiveReply } from "../live-reply";
import { ChatFiles, Markdown } from "../markdown";
import { MessageRow } from "../message";
import { PlanChecklist } from "../plan";
import { NativeQuestions } from "../questions";
import { useChatDeadline, useStableRecords } from "../render-isolation";
import { TurnError } from "../turn-error";
import { useChatScroll } from "../use-chat-scroll";
import { Interrupted, LANDING_MS, pairWork, RunSteps, SLOT_NOTICE_MS, Spinner, took, WorkSummary } from "../work";
import { AGENT_CARD, AgentLoading } from "./lazy-agent";
import type { AgentTab, AgentTabId } from "./store";

/**
 * One agent of a chat, in a tab beside it, as T3 Code shows a subagent: what it was asked, its conversation and steps
 * as they come, its plan and how it ended, then its model, state and time. It reads the Board's own thread
 * (convex/board.ts, thread) and answers, updates and stops it with the Board's controls.
 *
 * An agent is one of three: a sub-agent of the engine's own (its steps are tagged on its parent's run), a background
 * task with a chat of its own, or a task tracked in a turn of this chat, which has neither.
 */
export function AgentSurface({ id, known, conversationId, onName, onClose }: {
  id: AgentTabId; known?: Omit<AgentTab, "id">; conversationId: Id<"conversations">;
  onName: (tab: AgentTab) => void; onClose: () => void;
}) {
  const { dashboardKey: key } = useSession();
  const view = useQuery(api.board.thread, { key, id });
  // The chat's rows name a task as its agent did, so its tab does too, whatever the Board calls it.
  const title = (view?.task?.title ?? view?.thread.title)?.slice(0, 160);
  const engine = view?.thread.holder?.engine ?? known?.engine;
  useEffect(() => {
    if (title && (title !== known?.title || engine !== known?.engine)) onName({ id, title, engine });
  }, [id, title, engine]);
  if (view === undefined) return <AgentLoading engine={known?.engine} />;
  if (!view) return <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 pb-12 text-center" data-surface="agent" data-agent-gone>
    <span className="grid size-10 place-items-center rounded-full bg-muted text-muted-foreground"><BotIcon className="size-5" aria-hidden /></span>
    <p className="mt-3 text-sm font-medium" role="status">This agent was deleted</p>
    <Button size="sm" variant="outline" className="mt-3" onClick={onClose}>Close tab</Button>
  </div>;
  return <Agent id={id} view={view} conversationId={conversationId} />;
}

const NO_FILES: ReadonlyArray<{ path: string; url: string }> = [];
const byId = (item: { id: string }) => item.id;
const none = () => {};
const same = (text: string) => text.trim().replace(/\s+/g, " ");
const latest = <K extends FeedItem["kind"]>(feed: FeedItem[], kind: K) => feed.filter((item): item is Extract<FeedItem, { kind: K }> => item.kind === kind).at(-1);
const going = (thread: BoardThread) => thread.status === "working" || thread.status === "waiting";

function Agent({ id, view, conversationId }: { id: AgentTabId; view: ThreadView; conversationId: Id<"conversations"> }) {
  const { dashboardKey: key } = useSession();
  const { thread, task } = view;
  // Only a task's own chat holds messages; an engine's sub-agent has its words on the thread.
  const chat = task ? thread.chatId : undefined;
  const { results, status: page, loadMore } = usePaginatedQuery(api.dashboard.getChatMessages, chat ? { key, id: chat } : "skip", { initialNumItems: 30 });
  const files = useOptionalQuery(api.dashboard.getChatFiles, { key, id: chat ?? view.parent?.chatId ?? thread.sourceChatId ?? conversationId }).value;
  // What waits on the owner in the agent's own chat. This chat's own is asked beside the panel already.
  const runsIn = thread.chatId ?? (task?.status === "running" && going(thread) ? thread.sourceChatId : undefined);
  const asksIn = runsIn !== conversationId ? runsIn : undefined;
  const pending = useQuery(api.approvals.pending, { key })?.filter((item) => asksIn && item.chat?.id === asksIn) ?? [];
  useChatDeadline(pending.map((item) => item.expiresAt));
  const approvals = pending.filter((item) => item.expiresAt > Date.now());

  const ready = !chat || page !== "LoadingFirstPage";
  // Without a chat of its own its steps are what it holds (the read RunSteps makes): the place left is found once they are here.
  const turn = latest(view.feed, "run")?.runId;
  const steps = useOptionalQuery(api.dashboard.getRunSteps, chat ? "skip" : view.steps ? { key, runIds: [view.steps.runId], agent: view.steps.agent } : turn ? { key, runIds: [turn] } : "skip");
  const filled = chat ? ready : !(view.steps || turn) || steps.value !== undefined || steps.unavailable;
  const { scroller, atBottom, onScroll, followLiveReply, jumpToLatest, beginPagination, restorePagination } = useChatScroll(`panel:${id}`, filled);
  useLayoutEffect(() => { if (page !== "LoadingMore") restorePagination(); }, [page, results.length, restorePagination]);

  const result = latest(view.feed, "result");
  const error = latest(view.feed, "error");
  const said = useMemo(() => results.filter((message) => message.role === "assistant").map((message) => same(message.text)), [results]);
  return <ChatFiles.Provider value={files ?? NO_FILES}>
    <section className="flex min-h-0 flex-1 flex-col" data-surface="agent" data-agent-view={id} aria-label={task?.title ?? thread.title}>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={scroller} onScroll={onScroll} tabIndex={0} aria-label="Conversation" role="region" className="min-h-0 flex-1 overflow-y-auto overscroll-contain outline-none [scrollbar-gutter:stable] focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset">
          <div className="flex flex-col gap-4 px-4 pt-5 pb-6">
            {thread.ask.trim() && <div data-message-id="ask" data-agent-ask>
              <Bubble align="end" variant="muted" className="ml-auto max-w-[85%]"><BubbleContent className="rounded-3xl px-4 py-2.5 text-md [overflow-wrap:anywhere]">
                <Clamp lines><Markdown text={thread.ask} /></Clamp>
              </BubbleContent></Bubble>
            </div>}
            {!!thread.dependencies?.length && <Prerequisites items={thread.dependencies} />}
            {chat ? ready
              ? <TaskChat chat={chat} view={view} messages={results} approving={approvals.length > 0} onContentChange={followLiveReply}
                earlier={page === "CanLoadMore" && <Button variant="outline" size="sm" className="self-center" onClick={() => { beginPagination(); loadMore(30); }}>Load earlier messages</Button>} />
              : <Skeleton className="h-4 w-2/5" role="status" aria-label="Loading the conversation" />
              : task ? <TrackedTurn feed={view.feed} omitText={result?.text} /> : <SubAgent view={view} />}
            {view.plan && <PlanChecklist steps={view.plan} active={!ended(thread)} running={thread.status === "working"} className="my-0" />}
            {/* A task's reply is its result nearly always: said once. */}
            {result && ready && !said.some((text) => text.includes(same(result.text))) && <div data-message-id="result" data-message-text data-agent-result><Markdown text={result.text} /></div>}
            {error && (task || !view.output) && <Failure id={id} thread={thread} error={error} />}
          </div>
        </div>
        {!atBottom && <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center">
          <Button variant="outline" size="icon-sm" className="pointer-events-auto rounded-full bg-background shadow-md" aria-label="Jump to latest" onClick={jumpToLatest}><ArrowDownIcon /></Button>
        </div>}
      </div>
      <div className="flex max-h-[65%] shrink-0 flex-col px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="min-h-0 space-y-3 overflow-y-auto [&:not(:empty)]:pb-3" data-agent-actions>
          <Asks asksIn={asksIn} approvals={approvals} thread={thread} task={task} />
        </div>
        <AgentCard id={id} view={view} conversationId={conversationId} />
      </div>
    </section>
  </ChatFiles.Provider>;
}

const ended = (thread: BoardThread) => thread.status === "done" || thread.status === "failed";

function Prerequisites({ items }: { items: NonNullable<BoardThread["dependencies"]> }) {
  return <div className="text-sm" data-task-dependencies>
    <p className="mb-1 flex items-center gap-2 text-muted-foreground"><ListChecksIcon className="size-4" aria-hidden />Waits for</p>
    <ul className="space-y-1 pl-6">{items.map((item) => <li key={item.id} className="flex min-w-0 items-baseline gap-2">
      {item.status === "missing" ? <span className="min-w-0 flex-1 truncate">{item.title}</span>
        : <AgentLink tab={taskTab(item.id, item.title)} href={boardLink({ channel: "tasks", thread: `task:${item.id}` })} className="link min-w-0 flex-1 truncate">{item.title}</AgentLink>}
      <span className={cn("shrink-0 text-xs text-muted-foreground", ["failed", "cancelled", "missing"].includes(item.status) && "text-warning")}>{item.status}</span>
    </li>)}</ul>
  </div>;
}

/** A background task's own chat: its replies with their steps and agents, what was said to it, and the reply being written. */
function TaskChat({ chat, view: { thread, task }, messages: unsorted, approving, earlier, onContentChange }: {
  chat: Id<"conversations">; view: ThreadView; messages: ChatMessage[]; approving: boolean; earlier: ReactNode; onContentChange: () => void;
}) {
  const { dashboardKey: key } = useSession();
  const args = { key, id: chat };
  const runs = useOptionalQuery(api.dashboard.getChatRuns, args).value;
  const agents = useOptionalQuery(api.dashboard.getChatAgents, args).value ?? [];
  const artifacts = useOptionalQuery(api.interactive.list, { key, conversationId: chat }).value ?? [];
  const stable = useStableRecords(unsorted, byId);
  // The prompt its turn was given is the ask above, with Perry's rules for the work: never a message here.
  const messages = useMemo(() => stable.filter((message) => message.role !== "user" || !message.text.startsWith("🧩")).sort((a, b) => Number(Boolean(a.pending)) - Number(Boolean(b.pending)) || a.createdAt - b.createdAt), [stable]);
  // Held in Perry's queue until its computer has a free slot, as the chat itself tells it (chat-screen.tsx).
  const queuedSince = thread.label === "Retrying" ? undefined
    : stable.find((message) => message.role === "user" && message.pending && message.delivery?.stage === "queued" && (!message.queued || message.queued.now))?.createdAt;
  useChatDeadline([queuedSince === undefined ? undefined : queuedSince + SLOT_NOTICE_MS]);
  const waitingForSlot = queuedSince !== undefined && Date.now() - queuedSince >= SLOT_NOTICE_MS;
  const since = useOptionalQuery(api.dashboard.chatSummary, args).value?.workingSince;
  const landed = useChatDeadline((runs ?? []).filter((run) => run.status === "ok" && run.finishedAt !== undefined).map((run) => run.finishedAt! + LANDING_MS));
  const { workOf, liveWork, failedWork } = useMemo(() => pairWork(runs ?? [], messages), [runs, messages, landed]);
  const live = thread.label !== "Waiting for reset" && Boolean(liveWork || thread.status === "working");
  const unresponsive = thread.label === "Computer not responding";
  const last = messages.at(-1);
  const shown = new Set<string>();
  let from: number | undefined;
  // A message sent into the reply stays where it was sent (steps before it above, after it below). One read only after
  // the reply (late), or waiting in the queue, is below the work going on, where it will be.
  const next = (message: ChatMessage) => live && Boolean(message.steer ? message.steer.status === "late" : message.queued && !message.queued.now);
  // A turn that failed before it could reply: the message it was sent says so.
  const unanswered = (message: ChatMessage) => messages[messages.indexOf(message) + 1]?.role !== "assistant";
  const row = (message: ChatMessage) => {
    const work = workOf.get(message.id);
    // Steps from before an update the agent took in stay above it; the rest go on below.
    const before = live && liveWork && message.steer && message.steer.status !== "late" && liveWork.runIds.includes(message.steer.runId)
      ? <RunSteps runIds={liveWork.runIds} live held={approving} unresponsive={unresponsive} from={from} before={message.createdAt} /> : null;
    if (before) from = message.createdAt;
    const written = message.role === "assistant" ? artifacts.filter((item) => !shown.has(item.id) && (item.runId === message.runId || work?.runIds.includes(item.runId))) : [];
    for (const item of written) shown.add(item.id);
    return <Fragment key={message.id}>
      {before}
      <MessageRow message={message} work={work} agents={agentsForWork(agents, work)} assistant="Agent" latest={message === last} canEdit={false} canRegenerate={false} canBranch={false} busy={false}
        onEdit={none} onRegenerate={none} onBranch={none} />
      {written.map((item) => <InteractiveAnswer key={item.id} artifact={item} />)}
      {message.failure && (message.role === "assistant" || unanswered(message)) && (message.failure.error === "Stopped before it finished." ? <Interrupted />
        : !(task?.status === "failed" && message === last) && <TurnError {...message.failure} />)}
    </Fragment>;
  };
  return <>
    {earlier}
    {messages.filter((message) => !next(message)).map(row)}
    {live && <LiveReply conversationId={chat} onContentChange={onContentChange} work={liveWork} workFrom={from} agents={agentsForWork(agents, liveWork)} approving={approving} unresponsive={unresponsive}
      waitingForSlot={waitingForSlot} since={since} />}
    {messages.filter(next).map(row)}
    {!live && failedWork && (failedWork.stepCount > 0 || agentsForWork(agents, failedWork)) && <WorkSummary work={failedWork} state="failed"><AgentRows agents={agentsForWork(agents, failedWork) ?? []} /></WorkSummary>}
    {artifacts.filter((item) => !shown.has(item.id) && (liveWork?.runIds.includes(item.runId) || failedWork?.runIds.includes(item.runId))).map((item) => <InteractiveAnswer key={item.id} artifact={item} />)}
  </>;
}

/** A task tracked in a turn of a chat: that turn's steps. */
function TrackedTurn({ feed, omitText }: { feed: FeedItem[]; omitText?: string }) {
  return feed.filter((item) => item.kind === "run").map((item) => <div key={item.id} data-message-id={item.id}>
    <RunSteps runIds={[item.runId]} live={item.status === "working" || item.status === "waiting" || item.status === "blocked"} held={item.status === "waiting"} unresponsive={item.label === "Computer not responding"} omitText={omitText} />
  </div>);
}

/** An engine's own sub-agent: its steps, then what it wrote. */
function SubAgent({ view: { thread, output, steps } }: { view: ThreadView }) {
  const { dashboardKey: key } = useSession();
  const live = going(thread);
  // The same read its timeline makes: an agent that left no steps and no words says so.
  const read = useOptionalQuery(api.dashboard.getRunSteps, steps ? { key, runIds: [steps.runId], agent: steps.agent } : "skip").value;
  return <>
    {steps && read?.length !== 0 && <div data-message-id="steps" data-agent-steps><RunSteps runIds={[steps.runId]} agent={steps.agent} live={live} held={thread.status === "waiting"} omitText={output} /></div>}
    {output ? <div data-message-id="output" data-message-text data-agent-output><Markdown text={output} streaming={live} /></div>
      : live ? !read?.some((step) => step.status === "running") && <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><Spinner /><span className="shimmer motion-reduce:shimmer-none">Working</span></p>
        : read?.length === 0 && thread.status !== "failed" && <p className="text-sm text-muted-foreground" data-agent-empty>Nothing was recorded.</p>}
  </>;
}

function Failure({ id, thread, error }: { id: AgentTabId; thread: BoardThread; error: Extract<FeedItem, { kind: "error" }> }) {
  const { dashboardKey: key } = useSession();
  const notice = useQuery(api.dashboard.getInbox, { key })?.find((item) => noticeThread(item) === id) as Notice | undefined;
  const reason = thread.fix?.reason ?? error.text;
  return <div role="alert" className="space-y-2 rounded-xl border border-destructive/30 bg-destructive/5 px-3.5 py-3 text-sm" data-agent-error>
    <p className="[overflow-wrap:anywhere]">{reason}</p>
    {(error.step || error.text.trim() !== reason) && <details className="text-xs text-muted-foreground">
      <summary className="min-h-6 w-fit cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2">Details</summary>
      {error.step && <p className="mt-1">Last step: {error.step}</p>}
      {error.text.trim() !== reason && <p className="mt-1 max-h-72 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{error.text}</p>}
    </details>}
    {(thread.fix?.action === "retry" || notice) && <div className="flex flex-wrap gap-2">
      {thread.fix?.action === "retry" && <Retry thread={thread} />}
      {notice && <MarkUpdateRead notices={[notice]} />}
    </div>}
  </div>;
}

/** Retry, as its card on the Board offers it: carry on from where it stopped. */
function Retry({ thread }: { thread: BoardThread }) {
  const { answersOf } = useAnswers();
  const carryOut = useCarryOut();
  const [busy, setBusy] = useState(false);
  const retry = answersOf(thread, undefined, thread.href).find((answer) => answer.id === "retry");
  if (retry?.kind !== "do") return null;
  return <AnswerButton size="sm" answer={retry} busy={busy} onPress={() => { setBusy(true); void carryOut(thread.id, retry).finally(() => setBusy(false)); }} />;
}

/** What the agent needs from the owner, answered here as on the Board; while it works, the box to tell it something. */
function Asks({ asksIn, approvals, thread, task }: { asksIn?: Id<"conversations">; approvals: Array<Parameters<typeof LiveApproval>[0]["approval"]>; thread: BoardThread; task?: Doc<"tasks"> }) {
  const question = task?.status === "blocked" ? task.question : undefined;
  const need = question ? thread.need ?? askOf(question) : undefined;
  return <>
    {approvals.map((approval) => <LiveApproval key={approval.id} approval={approval} />)}
    {asksIn && <NativeQuestions conversationId={asksIn} />}
    {task && need && <div className="space-y-3 rounded-2xl border p-3.5" data-agent-question><NeedQuestion need={need} /><Answer key={task.decision?.version ?? task._id} task={task} yesNo={isYesNo(need.question)} /></div>}
    {task?.completion && task.status === "blocked" && <CompletionActions key={task.completion.version} task={task} note={false} />}
    {task?.status === "running" && (thread.canSteer ? <TaskSteering task={task} compact />
      // Stopped short with nothing running: why, in the Board's words. A plan only tracked here has nothing to say.
      : thread.status !== "working" && thread.status !== "waiting" && thread.label !== "Tracked" && thread.now && <p className="px-1 text-xs text-muted-foreground" data-task-presence>{thread.now}</p>)}
    {task?.status === "queued" && task.waiting && thread.label === "Waiting for reset" && thread.now && <p className="px-1 text-xs text-muted-foreground" data-task-presence>{thread.now}</p>}
  </>;
}

/** The Board's words for a state, as the chat's rows say them. */
const WORDS: Record<string, string> = { Running: "Working", Done: "Completed", Cancelled: "Stopped" };
const TONE: Partial<Record<BoardThread["status"], Tone>> = { working: "working", waiting: "needs-you", review: "needs-you", failed: "failed" };

/** The agent's engine and model, its state and time, and what can be done with it. */
function AgentCard({ id, view: { thread, task, feed, parent }, conversationId }: { id: AgentTabId; view: ThreadView; conversationId: Id<"conversations"> }) {
  const { dashboardKey: key } = useSession();
  const open = useContext(OpenAgent);
  const menu = useRef<HTMLButtonElement>(null);
  const cancel = useMutation(api.dashboard.cancelTask);
  const models = useOptionalQuery(api.models.options, { key }).value?.models ?? [];
  const [editing, setEditing] = useState(false);
  const work = useQuery(api.dashboard.getWork, editing ? { key } : "skip");
  const { engine, model: label, machine } = thread.holder ?? {};
  const { model, rest } = modelOfRun(label, engine);
  const name = model ? modelsOf(models, engine).find((item) => item.id === model)?.name ?? model : engine ? ENGINE_LABELS[engine] : "Agent";
  const route = latest(feed, "run")?.route;
  const word = WORDS[thread.label] ?? thread.label;
  const active = thread.status === "working";
  const time = <span className="nums truncate" data-agent-time ref={tickText((now) => thread.finishedAt === undefined && !active ? word
    : `${word} ${thread.finishedAt !== undefined ? "in" : "for"} ${took(Math.max(0, (thread.finishedAt ?? now) - thread.startedAt))}`, active)} />;
  const tone = TONE[thread.status];
  // Cancelling a task with a chat of its own stops its turn; one tracked in this chat only leaves the list, and the reply goes on.
  const stops = task?.status === "running" && thread.chatId;
  const parentTask = parent?.id.startsWith("task:") ? parent : undefined;
  return <div className={AGENT_CARD} data-agent-card data-agent-state={thread.status}>
    <ProviderIcon engine={engine} role="img" aria-label={engine ? ENGINE_LABELS[engine] : "Agent"} />
    <TextTip className="max-w-[45%] shrink-0 truncate font-medium" tip={<>
      {route ? <><p>{routeLabel(route)}</p><p>{PICKED_BY[route.by]}. {route.why}{route.retried ? " This run recovered from a usage limit." : ""}</p></> : <p>{[engine && ENGINE_LABELS[engine], model, ...rest].filter(Boolean).join(" · ") || "No model recorded"}</p>}
      {machine && <p>On {machine}</p>}
    </>}><span data-agent-model>{name}</span></TextTip>
    <span className="flex min-w-0 flex-1 items-center text-xs text-muted-foreground">{/* Said as it changes: the running time beside it would be read out every second. */}<span className="sr-only" role="status">{word}</span>{tone ? <StatusMark tone={tone} className="min-w-0 shrink">{time}</StatusMark> : time}</span>
    {task && ["running", "blocked", "queued"].includes(task.status) && <ActionButton size="sm" variant="ghost" className="text-muted-foreground" data-agent-stop
      action={() => cancel({ key, taskId: task._id })} success={stops ? "Stopped." : "Task cancelled."}
      confirm={{ title: stops ? "Stop this agent?" : "Cancel this task?", body: task.status === "running" && !thread.chatId ? `“${task.title}” is marked cancelled. The reply in its chat goes on.` : `Perry stops working on “${task.title}”. What it already did stays done.`, label: stops ? "Stop" : "Cancel task" }}>
      {stops && <SquareIcon />}{stops ? "Stop" : "Cancel task"}</ActionButton>}
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button ref={menu} size="icon-sm" variant="ghost" className="text-muted-foreground" aria-label="More" data-agent-more />}><MoreHorizontalIcon /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {thread.chatId && <DropdownMenuItem render={<Link href={`/chat/${thread.chatId}`} />}><MessageSquareIcon />Open full chat</DropdownMenuItem>}
        {thread.sourceChatId && thread.sourceChatId !== conversationId && <DropdownMenuItem render={<Link href={`/chat/${thread.sourceChatId}`} />}><MessageSquareIcon />Open its chat</DropdownMenuItem>}
        {parentTask && open && <DropdownMenuItem onClick={() => { if (menu.current) open({ id: parentTask.id as AgentTabId, title: parentTask.title, engine: parentTask.holder?.engine }, menu.current); }}><CornerLeftUpIcon />Open parent agent</DropdownMenuItem>}
        {task?.status === "queued" && <DropdownMenuItem onClick={() => setEditing(true)}><PencilIcon />Edit prerequisites</DropdownMenuItem>}
        <DropdownMenuItem render={<Link href={thread.href} />} data-agent-board={id}><SquareKanbanIcon />Open on the Board</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    {editing && task && work && <TaskDependenciesDialog key={task._id} task={task} tasks={work.tasks} dependencies={thread.dependencies ?? []} onClose={() => setEditing(false)} />}
  </div>;
}
