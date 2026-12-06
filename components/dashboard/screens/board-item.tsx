"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeftIcon, CheckIcon, ChevronDownIcon, ChevronUpIcon, FolderIcon, MessageSquareIcon, PanelRightIcon, UserIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { BoardHolder, BoardStatus, BoardThread, BoardView, BoardWaiting, FeedItem, ThreadView } from "@/convex/board";
import { plainReason, SYSTEM_PROMPT } from "@/convex/lib/plain";
import { PICKED_BY, routeLabel } from "@/convex/lib/routing";
import type { UpdateGroup } from "@/convex/lib/updates";
import { copyText, tickText, useNow } from "@/lib/format";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { ApprovalCard } from "../approval-card";
import { Markdown } from "../chat/markdown";
import { NativeQuestions } from "../chat/questions";
import { RunSteps } from "../chat/work";
import { PerryMark } from "../common";
import { ProviderIcon } from "../provider-icon";
import { TaskSteering } from "../task-steering";
import { useRemoving } from "../undo-remove";
import { Act, MarkUpdateRead, MoreMenu, noticeThread, Row, useThreadActions, type Action, type Notice } from "./board-actions";
import { AnswerButton, boxKey, LaterButtons, useAnswers, useCarryOut, WriteBox, type Answer } from "./board-answers";
import { GoalProgress, lineOf, Who, whoName, WorkCard, type CardProps } from "./board-card";
import { agentName, chatOf, computerName, firstLine, isLive, KIND, longAge, looseThread, projectName, questionOf, short, STATUS_LABEL } from "./board-lib";
import { StatusRing } from "./board-status";

/*
 * One piece of work opened on the Board: what it asks of the owner first, then its conversation, with its properties
 * beside them. Work that has a chat of its own opens in that chat instead; a plan, a goal, a schedule, a watch or a
 * request with no thread opens here as a page, and the quick look shows any of them beside the cards.
 */

/** "4m 12s": how long something has run, to the second. */
function span(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
const going = (status: BoardStatus) => status === "working" || status === "waiting" || status === "blocked";
const took = (from: number, to: number) => short(to - from).replace("now", "<1m");

type Detail = {
  id: string; projects: BoardView["projects"]; solo: boolean;
  /** The Board's own list is here: until then nothing can be called answered. */
  loaded: boolean;
  /** What waits on the owner on this item, or on one of its agents, whose title is `asker`. */
  waiting?: BoardWaiting; asker?: string; notices?: Notice[];
  /** An answer went through: the page offers the next item, the quick look moves on to it. */
  onAnswered: (text: string) => void;
  /** Just before one goes, while its card is still where it was. */
  onSending?: () => void;
  /** It was undone or refused after all. */
  onUndone?: () => void;
  onSeen: (thread: BoardThread) => void;
};

/** A request with no thread of its own: an approval, or a question a chat asks. */
const isLoose = (id: string) => id.startsWith("approval:") || id.startsWith("native-question:");

/** Everything an opened item needs, the same for its page and the quick look. */
function useDetail({ id, waiting: listed, onSeen }: Pick<Detail, "id" | "waiting" | "onSeen">) {
  const { dashboardKey } = useSession();
  const view = useQuery(api.board.thread, isLoose(id) ? "skip" : { key: dashboardKey, id });
  const thread = view?.thread;
  useEffect(() => { if (thread) onSeen(thread); }, [thread, onSeen]);
  // A question put off for later is no longer listed as waiting; it can still be answered here.
  const waiting = useMemo(() => listed ?? (view ? questionOf(view) : undefined), [listed, view]);
  return { view, waiting };
}

const TITLE = "text-[1.3125rem] leading-7 font-semibold tracking-[-0.01em] text-pretty outline-none [overflow-wrap:anywhere]";
/** The item's middle: its title, what it asks, its conversation, and the box to write back in. */
function Work({ view, waiting, asker, notices, onAnswered, onSending, onUndone, moved, actions, children, look = false }: Pick<Detail, "asker" | "notices" | "onAnswered" | "onSending" | "onUndone"> & {
  view: ThreadView; waiting?: BoardWaiting; moved?: ReactNode; actions: ReturnType<typeof useThreadActions>; children?: ReactNode; look?: boolean;
}) {
  const { thread, task } = view;
  const { answersOf, boxOf, later } = useAnswers();
  const carryOut = useCarryOut();
  const removing = useRemoving().has(thread.id);
  const [busy, setBusy] = useState("");
  const dock = useRef<HTMLDivElement>(null);
  const status = waiting && thread.label !== "Snoozed" ? "waiting" : thread.status;
  const putOff = removing ? undefined : later(waiting);
  const answers = removing ? [] : answersOf(thread, waiting, "").filter((answer) => answer.kind !== "look" && (answer.kind !== "go" || answer.href) && !(putOff && answer.id === "drop"));
  const box = removing ? undefined : boxOf(thread, answers);
  const press = async (answer: Answer) => {
    if (answer.kind === "write") { dock.current?.querySelector("textarea")?.focus(); return; }
    if (answer.kind === "go" || answer.kind === "look" || busy) return;
    setBusy(answer.id);
    onSending?.();
    if (await carryOut(thread.id, answer, onUndone)) onAnswered(answer.done);
    setBusy("");
  };
  const steering = task?.status === "running" && thread.canSteer;
  return <>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" data-thin data-scroll={`work:${thread.id}`}>
      <div className={cn("mx-auto w-full max-w-[45rem]", look ? "px-4.5 pt-2 pb-4.5" : "px-4 pt-6.5 pb-6 sm:px-7")}>
        <h1 tabIndex={-1} data-title className={cn("font-semibold text-pretty outline-none [overflow-wrap:anywhere]", look ? "text-[1.0625rem] leading-6" : TITLE)}>{thread.title}</h1>
        {moved}
        {!moved && <Ask view={view} waiting={waiting} asker={asker} status={status} onSending={onSending} onAnswered={onAnswered}>
          {(answers.length > 0 || actions.primary) && <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {answers.map((answer) => <AnswerButton key={answer.id} size="sm" answer={answer} busy={busy === answer.id} disabled={Boolean(busy)} onPress={() => void press(answer)} />)}
            <LaterButtons later={putOff} onPick={(answer) => void press(answer)} />
            {/* A failed schedule's Run again says it already. */}
            {actions.primary && !answers.some((answer) => answer.id === "run" || answer.kind === "go") && <Act action={actions.primary} variant={answers.length ? "ghost" : "outline"} />}
          </div>}
        </Ask>}
        {notices?.map((notice) => <News key={`${notice.kind}:${notice.id}:${notice.at}`} notice={notice} view={view} />)}
        {thread.kind === "goal" ? view.plan && <section className="mt-6.5"><Heading count={`${view.plan.filter((step) => step.status === "done").length} of ${view.plan.length}`}>Milestones</Heading><Plan steps={view.plan} running className="-mx-2 mt-1" /></section>
          : <Conversation view={view} withResult={Boolean(waiting && isLoose(waiting.id))} />}
        {children}
      </div>
    </div>
    {(box || steering) && <div ref={dock} className={cn("shrink-0", look ? "px-3 pb-3" : "px-4 pb-4 sm:px-7")} data-composer>
      <div className="mx-auto max-w-[41.5rem]">
        {steering ? <TaskSteering task={task} compact /> : <WriteBox key={boxKey(box!)} id={thread.id} answer={box!} dock onSending={onSending} onSent={() => onAnswered(box!.sent)} />}
      </div>
    </div>}
  </>;
}

const BIG = "mt-1.5 text-[0.9375rem] leading-[1.4375rem] text-pretty [overflow-wrap:anywhere]";
/** The block on top: what it asks, what it made, why it failed, or where it stands, with the answers right under. */
function Ask({ view, waiting, asker, status, onSending, onAnswered, children }: Pick<Detail, "asker" | "onSending" | "onAnswered"> & { view: ThreadView; waiting?: BoardWaiting; status: BoardStatus; children: ReactNode }) {
  const { thread } = view;
  const outcome = [...view.feed].reverse().find((item): item is Extract<FeedItem, { kind: "result" | "error" }> => item.kind === "result" || item.kind === "error");
  const error = outcome?.kind === "error" ? outcome : undefined;
  const result = outcome?.kind === "result" ? outcome : undefined;
  const reason = thread.fix?.reason ?? (error ? plainReason(error.text) ?? error.text : undefined);
  const shell = (inner: ReactNode, head: ReactNode = thread.label && thread.label !== "Failed" && status === thread.status ? thread.label : STATUS_LABEL[status]) => <section aria-label={STATUS_LABEL[status]} className="mt-4 rounded-xl border bg-sidebar px-4 py-3.5 dark:bg-popover" data-task-block>
    <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><StatusRing status={status} className="size-3.25" /><span>{head}</span></p>
    {inner}{children}
  </section>;
  if (waiting && isLoose(waiting.id)) return <>{asker && <p className="mt-4 -mb-2 text-[0.8125rem] text-muted-foreground" data-asker>{asker} asks</p>}<Request id={waiting.id} waiting={waiting} loaded onSending={onSending} onAnswered={onAnswered} /></>;
  if (waiting) {
    const { need } = waiting;
    return shell(<>
      <p className={BIG} data-need-question>{need.garbled ? "Perry's question came through garbled." : <>{asker && <span className="text-muted-foreground">{asker}: </span>}{need.question}</>}</p>
      {need.garbled && <Small>Say what you want in your own words, or drop it.</Small>}
      {need.expired && <Small>Perry first checks it is still needed, then asks for a new approval.</Small>}
      <More label={need.garbled ? "Show what Perry wrote" : "Show details"} text={need.garbled ? waiting.text : need.details} data-need-details />
    </>, <>{status === "waiting" ? <>Waiting for you for <span ref={tickText((now) => longAge(now - waiting.at))} /></> : thread.label}{waiting.count && waiting.count > 1 ? ` · asked ${waiting.count} times` : ""}</>);
  }
  if (thread.status === "failed" && reason) return shell(<div data-fix>
    <p className={BIG} data-fix-reason>{reason}</p>
    {thread.fix?.action === "retry" && <Small>Retry keeps what is done and picks up where it stopped.</Small>}
    {thread.fix?.action === "chat" && (thread.chatId ?? thread.sourceChatId) && <Small>What it finished is saved. Open its chat to carry on.</Small>}
    <More label="Show the full error" text={error && error.text.trim() !== reason ? error.text : undefined} />
  </div>);
  if (thread.kind === "goal") return shell(<>
    {thread.progress?.idleDays !== undefined && <p className={BIG} data-goal-nudge>No progress in <span className="tabular-nums">{thread.progress.idleDays}</span> days.</p>}
    {thread.ask !== thread.title && <p className={BIG}>{thread.ask}</p>}
    {thread.progress?.total ? <GoalProgress progress={thread.progress} className="mt-3" /> : null}
  </>, thread.label);
  if (result && !isLive(thread)) return shell(<Clamp><div className={cn(BIG, "[&_.prose-chat]:text-[0.9375rem]")} data-result><Markdown text={result.text} /></div></Clamp>);
  const line = lineOf(thread);
  return shell(line && <p className={BIG} data-task-presence>{isLive(thread) ? <span className="shimmer motion-reduce:shimmer-none">{line}</span> : line}</p>,
    <>{thread.status === thread.label.toLowerCase() || isLive(thread) ? STATUS_LABEL[status] : thread.label}{isLive(thread) && <> · <span className="tabular-nums" ref={tickText((now) => span(now - (thread.runningSince ?? thread.startedAt)))} /></>}</>);
}
const Small = ({ children }: { children: ReactNode }) => <p className="mt-1.5 text-[0.8125rem] text-muted-foreground">{children}</p>;
/** What an agent wrote word for word, folded. */
function More({ label, text, ...props }: { label: string; text?: string } & Record<`data-${string}`, unknown>) {
  if (!text) return null;
  return <details className="mt-2.5 text-xs text-muted-foreground" {...props}>
    <summary className="w-fit cursor-pointer rounded-sm outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-3">{label}</summary>
    <p className="mt-1.5 max-h-72 overflow-y-auto rounded-lg border bg-background px-2.5 py-2 text-[0.8125rem] whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</p>
  </details>;
}

/** An approval or a chat's own question in full, answered where it is read. */
function Request({ id, waiting, loaded, ...answer }: Pick<Detail, "id" | "waiting" | "loaded" | "onSending" | "onAnswered">) {
  if (id.startsWith("approval:")) return <Approval id={id} {...answer} />;
  return <div className="mt-4">{waiting ? <NativeQuestions conversationId={waiting.href.slice("/chat/".length) as Id<"conversations">} {...answer} /> : loaded ? <p className="text-muted-foreground">That question was answered.</p> : <Skeleton className="h-24 rounded-xl" />}</div>;
}

/** One that has expired since says so. */
function Approval({ id, ...answer }: { id: string } & Pick<Detail, "onSending" | "onAnswered">) {
  const { dashboardKey } = useSession();
  const selected = useQuery(api.approvals.active, { key: dashboardKey, id: id.slice("approval:".length) });
  const now = useNow(1_000);
  const approval = selected && selected.expiresAt > now ? selected : null;
  return <div className="mt-4" data-approval-card>
    {approval ? <div className="rounded-xl border bg-sidebar py-1 text-sm dark:bg-popover [&_pre]:px-2.5 [&_pre]:py-2 [&_pre]:text-[13px] [&_pre]:[overflow-wrap:normal]"><ApprovalCard approval={approval} now={now} showChat={false} bare {...answer} /></div>
      : selected === undefined ? <Skeleton className="h-24 rounded-xl" /> : <p className="text-muted-foreground">That approval was answered or has expired.</p>}
  </div>;
}

/** News about it that the owner has not marked read, unless the block above already says the same. */
function News({ notice, view }: { notice: Notice; view: ThreadView }) {
  const same = (text: string) => text.trim().replace(/\s+/g, " ");
  const said = view.feed.some((item) => (item.kind === "result" || item.kind === "error") && same(item.text) === same(notice.text));
  return <div className="mt-2 flex items-center gap-3 px-4 text-[0.8125rem] text-muted-foreground" data-notice>
    <p className="line-clamp-3 min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{said ? "New since you last looked." : notice.text}</p>
    <MarkUpdateRead notices={[notice]} size="xs" />
  </div>;
}

function Heading({ children, count }: { children: ReactNode; count?: ReactNode }) {
  return <h2 className="text-[0.8125rem] font-semibold">{children}{count !== undefined && <span className="ml-2 font-medium text-muted-foreground tabular-nums">{count}</span>}</h2>;
}

/** Who said it, when, and what. */
function Message({ name, at, engine, mark, children }: { name: string; at?: number; engine?: BoardHolder["engine"]; mark?: ReactNode; children: ReactNode }) {
  return <div className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-2.5 py-2">
    <span aria-hidden className="grid size-6 place-items-center overflow-hidden rounded-full bg-accent">{engine ? <ProviderIcon engine={engine} className="size-3.25" /> : mark ?? <PerryMark className="size-5.5" />}</span>
    <div className="min-w-0">
      <p className="text-[0.8125rem]"><span className="font-semibold">{name}</span>{at !== undefined && <time dateTime={new Date(at).toISOString()} className="ml-1.5 text-xs text-muted-foreground" ref={tickText((now) => now - at < 60_000 ? "now" : `${longAge(now - at)} ago`)} />}</p>
      {children}
    </div>
  </div>;
}
const YOU = <UserIcon className="size-3.5 text-muted-foreground" />;
const nameOf = (holder?: BoardHolder) => holder ? whoName({ kind: "task", holder } as BoardThread) : "Perry";

/** What was asked, then each turn's own steps, updates and replies, oldest first. */
function Conversation({ view, withResult }: { view: ThreadView; /** A request has the block on top, so what it made last is said here. */ withResult: boolean }) {
  const { thread } = view;
  const runs = view.feed.filter((item) => item.kind === "run");
  // Typed on the Board. Any other task's brief is Perry's own writing, also when the owner asked for it in a chat.
  const typed = view.task && !view.task.origin && !view.task.requestKey && !view.task.initiative;
  const asked = thread.kind === "agent" ? { name: nameOf(view.parent?.holder), engine: view.parent?.holder?.engine } : thread.kind === "chat" || typed ? { name: "You", mark: YOU } : { name: "Perry" };
  const said = (text: string, at?: number) => <Message {...asked} at={at}><Clamp lines><p className="mt-0.5 whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</p></Clamp></Message>;
  return <section className="mt-6.5" data-conversation>
    <Heading>Conversation</Heading>
    <div className="mt-1">
      {/* A chat's turns each answer a message of their own. */}
      {/* A schedule's start is its latest run's, not when it was asked for. */}
      {thread.kind !== "chat" && (typed || !SYSTEM_PROMPT.test(thread.ask)) && said(thread.ask, thread.kind === "job" || thread.kind === "heartbeat" ? undefined : thread.startedAt)}
      {view.agents && <p className="py-1 pl-8.5 text-xs text-muted-foreground">{whoName(thread)} started {view.agents.length === 1 ? "an agent" : `${view.agents.length} agents`}</p>}
      {/* A sub-agent's own steps, live, then what it wrote. */}
      {thread.kind === "agent" && (view.output || going(thread.status) || view.steps) && <Message name={whoName(thread)} at={thread.startedAt} engine={thread.holder?.engine}>
        {view.steps && <div className="[&_.prose-chat]:text-sm [&_[data-work-timeline]]:pt-0.5" data-agent-steps><RunSteps runIds={[view.steps.runId]} agent={view.steps.agent} live={going(thread.status)} /></div>}
        {view.output ? <div className="[&_.prose-chat]:text-sm" data-agent-output><Markdown text={view.output} streaming={thread.status === "working"} /></div> : going(thread.status) && <p className="text-muted-foreground">Working…</p>}
      </Message>}
      <ol aria-label="Turns" data-feed>
        {view.feed.map((item) => {
          if (item.kind === "run") return <li key={item.id} data-feed-run={item.status}>
            {item.ask && said(item.ask, item.at)}
            <Message name={nameOf(item.holder)} at={item.at} engine={item.holder?.engine}>
              {runs.length > 1 && item.status !== "done" && <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><StatusRing status={item.status} className="size-3" />{item.label}</p>}
              <div className="[&_.prose-chat]:text-sm [&_[data-work-timeline]]:pt-0.5"><RunSteps runIds={[item.runId]} live={going(item.status)} held={item.status === "waiting"} unresponsive={item.label === "Computer not responding"} omitText={item.omit} /></div>
              {item.route && <details className="mt-1 text-xs text-muted-foreground" data-route>
                <summary className="w-fit cursor-pointer rounded-sm py-1 outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-3.5">Engine, model and thinking</summary>
                <p className="pt-1 text-foreground [overflow-wrap:anywhere]">{routeLabel(item.route)} <span className="text-muted-foreground">· {item.route.tier} tier</span></p>
                <p className="pb-1 [overflow-wrap:anywhere]">{PICKED_BY[item.route.by]}. {item.route.why}{item.route.retried ? " This run recovered from a usage limit." : ""}</p>
              </details>}
            </Message>
          </li>;
          if (item.kind === "said") return <li key={item.id}><Message name="You" mark={YOU} at={item.at}><p className="mt-0.5 whitespace-pre-wrap [overflow-wrap:anywhere]">{item.text}</p></Message></li>;
          if (item.kind === "update") return <li key={item.id}><Message name="Perry" at={item.at}><p className="mt-0.5 whitespace-pre-wrap [overflow-wrap:anywhere]">{item.text}</p></Message></li>;
          if (item.kind === "result" && withResult) return <li key={item.id} className="pb-2 pl-8.5 [&_.prose-chat]:text-sm" data-feed-result><Clamp><Markdown text={item.text} /></Clamp></li>;
          // The latest outcome is in the block on top; why an earlier run failed is said where it did.
          if (item.kind === "error" && runs.some((run) => run.at > item.at)) return <li key={item.id} className="pb-2 pl-8.5 text-muted-foreground [overflow-wrap:anywhere]" data-feed-error>{plainReason(item.text) ?? item.text}</li>;
          return null;
        })}
      </ol>
    </div>
  </section>;
}

/** Long text, a few lines with the rest a click away. */
function Clamp({ children, lines = false }: { children: ReactNode; lines?: boolean }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { const node = box.current; if (node && !open) setLong(node.scrollHeight > node.clientHeight + 2); }, [children, open]);
  return <div>
    <div ref={box} className={cn(!open && (lines ? "max-h-[7.5rem]" : "max-h-72"), "overflow-hidden")}>{children}</div>
    {(long || open) && <button type="button" className="mt-0.5 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Show less" : "Show all"}</button>}
  </div>;
}

const STEP = { pending: ["queued", "Not started"], active: ["working", "In progress"], done: ["done", "Done"], skipped: ["blocked", "Skipped"], unconfirmed: ["queued", "Not confirmed"] } as const;
/** Its steps. A saved checklist says what was reported; only a live worker can be on a step now. */
function Plan({ steps, running, className }: { steps: NonNullable<ThreadView["plan"]>; running: boolean; className?: string }) {
  return <div className={className}>
    <ol data-plan>{steps.map((step, index) => {
      const shown = !running && (step.status === "active" || step.status === "pending") ? "unconfirmed" : step.status;
      return <li key={index} data-step={shown} className={cn("flex items-start gap-2 px-2 py-1 leading-4.5", shown !== "active" && "text-muted-foreground", shown === "pending" && "text-foreground", shown === "skipped" && "line-through")}>
        <StatusRing status={STEP[shown][0]} className="mt-0.5 size-3.25" /><span className="sr-only">{STEP[shown][1]}: </span><span className="min-w-0 [overflow-wrap:anywhere]">{step.title}</span>
      </li>;
    })}</ol>
    {!running && steps.some((step) => step.status === "active" || step.status === "pending") && <p className="px-2 pt-1 text-xs text-muted-foreground" data-plan-recorded>Steps not ticked were never confirmed.</p>}
  </div>;
}

const H3 = "mt-4.5 mb-1 flex justify-between px-2 text-xs font-semibold";
const Value = ({ children }: { children: ReactNode }) => <span className="flex min-w-0 items-center gap-1.75">{children}</span>;
/** Who does it, where, on which project, its plan, its agents and its runs. */
function Properties({ view, waiting, projects, solo, rows, place, page = false }: { view: ThreadView; waiting?: BoardWaiting; projects: BoardView["projects"]; solo: boolean; rows: ReactNode[]; place: (thread: string) => string; /** On an item's own page another item takes its place, so Board still goes straight back. */ page?: boolean }) {
  const { thread } = view;
  const status = waiting && thread.label !== "Snoozed" ? "waiting" : thread.status;
  const project = projectName(thread, projects);
  const error = thread.status === "failed" ? view.feed.filter((item) => item.kind === "error").at(-1) : undefined;
  const runs = view.feed.filter((item): item is Extract<FeedItem, { kind: "run" }> => item.kind === "run").reverse();
  const schedule = thread.kind === "job" || thread.kind === "heartbeat";
  const since = waiting?.at ?? thread.updatedAt;
  return <div className="text-[0.8125rem]" data-properties>
    <h2 className="mb-1 px-2 text-xs font-semibold">Properties</h2>
    <dl>
      <Row label="Status"><Value><StatusRing status={status} />{status === thread.status && thread.label ? thread.label : STATUS_LABEL[status]}</Value></Row>
      {thread.kind !== "goal" && thread.kind !== "watch" && <Row label="Agent" data-holder=""><Value><Who thread={thread} />{agentName(thread.holder) ?? (thread.kind === "task" ? "Perry" : "None yet")}</Value></Row>}
      {thread.holder?.model && <Row label={schedule ? "Last used" : "Model"}>{thread.holder.model}</Row>}
      {thread.holder?.machine && !solo && <Row label="Computer">{computerName(thread.holder.machine)}</Row>}
      {project && <Row label="Project"><Value><FolderIcon aria-hidden className="size-3.5 text-muted-foreground" />{project}</Value></Row>}
      <Row label="Type">{KIND[thread.kind]}</Row>
      {rows}
      <Row label={status === "waiting" ? "Waiting" : "Changed"}><span ref={tickText((now) => status === "waiting" ? longAge(now - since) : now - since < 60_000 ? "Just now" : `${longAge(now - since)} ago`)} /></Row>
      {thread.finishedAt !== undefined && thread.finishedAt > thread.startedAt && thread.holder && <Row label="Took">{span(thread.finishedAt - thread.startedAt)}</Row>}
      {error?.kind === "error" && error.step && <Row label="Last step" data-last-step="">{error.step}</Row>}
      {view.parent && <Row label="Part of"><Link href={place(view.parent.id)} replace={page} scroll={false} className="underline-offset-2 hover:underline" data-parent-link>{view.parent.title}</Link></Row>}
      {thread.agentTitle && <Row label="Perry's title"><span className="text-muted-foreground">{thread.agentTitle}</span></Row>}
    </dl>
    {!!thread.dependencies?.length && <><h3 className={H3}>Waits for</h3><ul data-task-dependencies>{thread.dependencies.map((item) => <li key={item.id} className="flex min-h-7.5 items-center gap-2 px-2">
      {item.status === "missing" ? <span className="min-w-0 flex-1 truncate">{item.title}</span> : <Link href={place(`task:${item.id}`)} replace={page} scroll={false} className="min-w-0 flex-1 truncate underline-offset-2 hover:underline">{item.title}</Link>}
      <span className={cn("shrink-0 text-xs text-muted-foreground", (item.status === "failed" || item.status === "cancelled" || item.status === "missing") && "text-warning")}>{item.status}</span>
    </li>)}</ul></>}
    {view.plan && thread.kind !== "goal" && <><h3 className={H3}>Plan <span className="font-medium text-muted-foreground tabular-nums">{view.plan.filter((step) => step.status === "done").length} of {view.plan.length}</span></h3><Plan steps={view.plan} running={thread.status === "working" || thread.status === "waiting" && view.task?.status === "running"} /></>}
    {view.agents && <><h3 className={H3}>Agents <span className="font-medium text-muted-foreground tabular-nums">{view.agents.length}</span></h3><ul data-pane-agents>{view.agents.map((agent) => <li key={agent.id}>
      <Link href={chatOf(agent) ?? place(agent.id)} scroll={false} title={agent.title} className="flex min-h-7.5 items-center gap-2 rounded-md px-2 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
        <StatusRing status={agent.status} className="size-3.25" /><span className="min-w-0 flex-1 truncate">{agent.title}</span>
        <span className="text-muted-foreground tabular-nums">{agent.finishedAt !== undefined ? took(agent.startedAt, agent.finishedAt) : <span ref={tickText((now) => short(now - agent.startedAt))} />}</span>
      </Link></li>)}</ul></>}
    {runs.length > 0 && <><h3 className={H3}>Latest runs</h3><ul data-runs>{runs.map((run) => <li key={run.id} className="flex min-h-7.5 items-center gap-2 px-2">
      {run.holder?.engine ? <ProviderIcon engine={run.holder.engine} className="size-3.25" /> : <PerryMark className="size-4" />}
      <span className="min-w-0 flex-1 truncate">{nameOf(run.holder)}<span className="text-muted-foreground"> · <span ref={tickText((now) => now - run.at < 60_000 ? "now" : `${longAge(now - run.at)} ago`)} /></span></span>
      <span className="text-muted-foreground tabular-nums">{run.endedAt !== undefined ? took(run.at, run.endedAt) : <span ref={tickText((now) => short(now - run.at))} />}</span><StatusRing status={run.status} className="size-3.25" />
    </li>)}</ul></>}
  </div>;
}

const Loading = () => <div className="mx-auto w-full max-w-[45rem] space-y-3 px-7 pt-7" role="status" aria-label="Loading"><Skeleton className="h-7 w-2/3" /><Skeleton className="h-28 rounded-xl" /></div>;
const copyLink = (id: string): Action => ({ label: "Copy link", run: () => copyText(new URL(`/board?thread=${encodeURIComponent(id)}`, window.location.href).href), success: "Link copied." });

/** What an item has to say to the owner right now: a request, a failure, a result. A new one takes the place of "Answered". */
const wordOf = (thread: BoardThread, waiting?: BoardWaiting) => thread.label === "Snoozed" ? "" : waiting ? waiting.also?.length ? `${waiting.also[0].id}:${waiting.also[0].version ?? ""}` : waiting.id : thread.status === "review" ? `review:${thread.reviewVersion}`
  : thread.status === "failed" || thread.status === "done" && (thread.kind === "job" || thread.kind === "heartbeat") ? `${thread.status}:${thread.updatedAt}` : "";

/** The item as a page of the Board: its column on the left, itself, its properties on the right. */
export function ItemPage({ home, list, step, back, next, place, ...detail }: Detail & {
  /** The column it was opened from, which stays its list after the item has moved on. */
  home: BoardStatus; list: CardProps[];
  step: (by: 1 | -1) => string | undefined; back: () => void; next?: CardProps; place: (thread: string) => string;
}) {
  const { id, onAnswered } = detail;
  const router = useRouter();
  const { view, waiting } = useDetail(detail);
  const thread = view?.thread;
  // Work with a chat of its own is in that chat, also from an old link. One whose chat starts while it is being read
  // here stays put, with Open chat: nobody is moved to another page mid-sentence.
  const stays = useRef(false);
  const chat = thread && chatOf(thread, detail.waiting);
  const leaves = Boolean(chat && !stays.current);
  if (thread && !chat) stays.current = true;
  useEffect(() => { if (leaves) router.replace(chat!); }, [leaves, chat, router]);
  const [moved, setMoved] = useState<{ text: string; next?: CardProps; word: string; rest: string; worked?: boolean } | null>(null);
  const [side, setSide] = useState(true);
  const page = useRef<HTMLElement>(null);
  const ready = Boolean(thread || isLoose(id) && waiting);
  useEffect(() => { if (ready) page.current?.querySelector<HTMLElement>("[data-title]")?.focus({ preventScroll: true }); }, [ready]);
  const word = thread ? wordOf(thread, waiting) : waiting?.id ?? "";
  // What it already had to say under the request (a schedule's last result) is no news once the request is answered.
  const rest = thread ? wordOf(thread) : "";
  const sent = useRef({ word: "", rest: "" });
  const sending = useCallback(() => { sent.current = { word, rest }; }, [word, rest]);
  const answered = useCallback((text: string) => { setMoved({ text, next, ...sent.current }); onAnswered(text); }, [next, onAnswered]);
  const status = thread?.status;
  useEffect(() => setMoved((was) => {
    if (!was) return was;
    // A schedule run again reads as done for the moment before its run starts: that is no news yet.
    const starting = !was.worked && was.word.startsWith("failed:") && word.startsWith("done:");
    if (word && word !== was.word && word !== was.rest && !starting || was.worked && status === "done") return null;
    return !was.worked && (status === "working" || status === "queued") ? { ...was, worked: true } : was;
  }), [word, status, moved]);
  const at = list.findIndex((item) => item.thread.id === id);
  // Beside it, its own card stays in sight however long its column is, also when the column comes after the item.
  const listed = at >= 0;
  useEffect(() => { if (listed) page.current?.querySelector("[data-current]")?.scrollIntoView({ block: "nearest" }); }, [listed]);
  const done = Boolean(moved);
  useEffect(() => { if (done) page.current?.querySelector<HTMLElement>("[data-next]")?.focus(); }, [done]);
  const [before, after] = [step(-1), step(1)];
  const shown = thread && !leaves ? view : undefined;
  const banner = moved && <div role="status" className="mt-4 flex items-center gap-2.5 rounded-xl bg-brand-soft px-3.5 py-3 font-medium" data-moved>
    <CheckIcon aria-hidden className="size-4 shrink-0" /><span className="min-w-0 flex-1">{moved.text}</span>
    {moved.next && <Button size="sm" className="max-w-[60%] min-w-0 shrink" nativeButton={false} title={moved.next.thread.title} data-next render={<Link href={moved.next.href} replace scroll={false} />}><span className="truncate">Next: {moved.next.thread.title}</span></Button>}
  </div>;
  return <main id="content" tabIndex={-1} ref={page} className="@container flex min-w-0 flex-1 flex-col outline-none" data-pane={id}>
    <header data-desktop-bar="" className="flex h-12 shrink-0 items-center gap-1 border-b pl-[calc(0.75rem+var(--desktop-inset-left,0px))] pr-[calc(0.75rem+var(--desktop-inset-right,0px))]">
      <SidebarTrigger className="text-muted-foreground" />
      <Button variant="ghost" size="sm" className="text-muted-foreground" title="Back to the Board (Esc)" onClick={back} data-back><ArrowLeftIcon />Board</Button>
      <span aria-hidden className="text-muted-foreground @max-[36rem]:hidden">/</span>
      <span className="ml-1 flex min-w-0 items-center gap-1.75 font-medium @max-[36rem]:hidden"><StatusRing status={home} /><span className="truncate">{STATUS_LABEL[home]}</span></span>
      {list.length > 0 && <span className="ml-1 shrink-0 text-xs text-muted-foreground tabular-nums @max-[36rem]:hidden">{at >= 0 ? `${at + 1} of ${list.length}` : `${list.length} left`}</span>}
      <Button variant="ghost" size="icon-xs" className="text-muted-foreground" aria-label="Previous" title="Previous (K)" disabled={!before} nativeButton={!before} {...(before ? { render: <Link href={before} replace scroll={false} /> } : {})}><ChevronUpIcon className="size-3.75!" /></Button>
      <Button variant="ghost" size="icon-xs" className="text-muted-foreground" aria-label="Next" title="Next (J)" disabled={!after} nativeButton={!after} {...(after ? { render: <Link href={after} replace scroll={false} /> } : {})}><ChevronDownIcon className="size-3.75!" /></Button>
      <span className="min-w-0 flex-1" />
      {shown && <ItemActions view={shown} id={id} back={back} />}
      {!isLoose(id) && <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Properties" title="Properties" aria-pressed={side} onClick={() => setSide(!side)}><PanelRightIcon /></Button>}
    </header>
    <div className="flex min-h-0 flex-1">
      <section aria-label={STATUS_LABEL[home]} data-kanban-column={home} className="flex w-66 shrink-0 flex-col border-r @max-[72rem]:hidden">
        <header className="flex h-9.5 shrink-0 items-center gap-1.75 px-3 text-[0.8125rem] font-semibold"><StatusRing status={home} />{STATUS_LABEL[home]}<span className="font-medium text-muted-foreground tabular-nums">{list.length}</span></header>
        <ul className="min-h-0 flex-1 overflow-y-auto overscroll-contain pl-1.5 pt-0.5" data-thin>{list.slice(0, Math.max(60, at + 10)).map((item) => <WorkCard key={item.thread.id} {...item} plain current={item.thread.id === id} />)}</ul>
      </section>
      {isLoose(id) ? <div className="mx-auto w-full max-w-[45rem] overflow-y-auto px-4 pt-6.5 sm:px-7">{waiting && <h1 tabIndex={-1} data-title className={TITLE}>{looseThread(waiting).title}</h1>}{banner ?? <Request id={id} waiting={waiting} loaded={detail.loaded} onSending={sending} onAnswered={answered} />}</div>
        : view === null ? <div className="m-auto max-w-xs p-6 text-center text-muted-foreground"><p className="font-semibold text-foreground">This item is gone</p><Button variant="outline" size="sm" className="mt-3" onClick={back}>Back to the Board</Button></div>
        : !shown ? <Loading />
        : <Opened key={id} {...detail} view={shown} waiting={waiting} side={side} back={back} place={place} onSending={sending} onAnswered={answered} onUndone={() => setMoved(null)} moved={banner} />}
    </div>
  </main>;
}

/** Split from the page so its queries start once the item is known. */
function Opened({ view, waiting, side, back, place, moved, projects, solo, ...detail }: Detail & { view: ThreadView; side: boolean; back: () => void; place: (thread: string) => string; moved: ReactNode }) {
  const actions = useThreadActions(view.thread, view.task, back);
  const facts = <Properties view={view} waiting={waiting} projects={projects} solo={solo} rows={actions.rows} place={place} page />;
  return <>
    <section aria-label={view.thread.title} className="flex min-w-0 flex-1 flex-col">
      <Work {...detail} view={view} waiting={waiting} actions={actions} moved={moved}>{side && <div className="-mx-2 mt-8 border-t pt-4 @min-[52rem]:hidden">{facts}</div>}</Work>
    </section>
    {side && <aside aria-label="Properties" className="w-68 shrink-0 overflow-y-auto overscroll-contain border-l px-3 pt-3.5 pb-6 @max-[52rem]:hidden" data-thin>{facts}</aside>}
    {actions.dialogs}
  </>;
}

function ItemActions({ view, id, back }: { view: ThreadView; id: string; back: () => void }) {
  const { more, dialogs } = useThreadActions(view.thread, view.task, back);
  const chat = view.thread.chatId ?? view.thread.sourceChatId;
  return <>
    {chat && <Button variant="ghost" size="sm" className="text-muted-foreground" nativeButton={false} render={<Link href={`/chat/${chat}`} />}><MessageSquareIcon />Open chat</Button>}
    <MoreMenu actions={[copyLink(id), ...more.filter((action) => action.label !== "Open chat")]} />
    {dialogs}
  </>;
}

const LOOK = "absolute top-2.5 right-3 bottom-3 z-20 flex w-[min(29.375rem,calc(100%-1.5rem))] flex-col overflow-hidden rounded-xl border bg-background text-sm shadow-xl motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-right-2 motion-safe:duration-150";
function LookFrame({ id, label, status, open, onOpen, close, menu, children }: { id: string; label: string; status?: BoardStatus; open?: string; onOpen?: (event: MouseEvent) => void; close: () => void; menu?: ReactNode; children: ReactNode }) {
  return <aside role="dialog" aria-label={label} className={LOOK} data-look data-pane={id}>
    <div className="flex items-center gap-1.5 pt-2 pr-2 pb-1 pl-4.5 text-xs text-muted-foreground">
      {status && <StatusRing status={status} className="size-3.25" />}<span className="flex-1">{status ? "Quick look" : "Update"}</span>
      {status && <span className="flex gap-1 pointer-coarse:hidden"><Kbd>J</Kbd><Kbd>K</Kbd></span>}
      {open && <Button variant="outline" size="xs" nativeButton={false} render={<Link href={open} onClick={onOpen} />}>Open</Button>}
      {menu}
      <Button variant="ghost" size="icon-xs" aria-label="Close" title="Close (Esc)" onClick={close}><XIcon className="size-3.5!" /></Button>
    </div>
    {children}
  </aside>;
}

/** Any item in full beside the cards, which stay in reach: J and K move on with it open. */
export function QuickLook({ open, onOpen, close, place, ...detail }: Detail & { open: string; /** Opened from here as from its card: the Board keeps its place. */ onOpen: (event: MouseEvent) => void; close: () => void; place: (thread: string) => string }) {
  const { view, waiting } = useDetail(detail);
  const { id } = detail;
  const label = `Quick look${view ? `: ${view.thread.title}` : ""}`;
  if (isLoose(id)) return <LookFrame id={id} label={label} status="waiting" open={open} onOpen={onOpen} close={close}><div className="overflow-y-auto px-4.5 pb-4.5"><Request id={id} waiting={waiting} loaded={detail.loaded} onSending={detail.onSending} onAnswered={detail.onAnswered} /></div></LookFrame>;
  if (!view) return <LookFrame id={id} label={label} status="queued" close={close}>{view === null ? <p className="px-4.5 py-2 text-muted-foreground">This item is gone.</p> : <div className="space-y-3 px-4.5 pt-2" role="status" aria-label="Loading"><Skeleton className="h-6 w-2/3" /><Skeleton className="h-24 rounded-xl" /></div>}</LookFrame>;
  return <Look {...detail} view={view} waiting={waiting} open={open} onOpen={onOpen} close={close} place={place} label={label} />;
}
function Look({ view, waiting, open, onOpen, close, place, label, projects, solo, ...detail }: Detail & { view: ThreadView; open: string; onOpen: (event: MouseEvent) => void; close: () => void; place: (thread: string) => string; label: string }) {
  const actions = useThreadActions(view.thread, view.task, close);
  return <LookFrame id={detail.id} label={label} status={waiting && view.thread.label !== "Snoozed" ? "waiting" : view.thread.status} open={open} onOpen={onOpen} close={close} menu={<MoreMenu actions={actions.more} />}>
    {/* The quick look's own Open goes to the chat already. */}
    <Work {...detail} view={view} waiting={waiting} actions={actions.primary?.label === "Open chat" ? { ...actions, primary: undefined } : actions} look>
      <div className="-mx-2 mt-6 border-t pt-4"><Properties view={view} waiting={waiting} projects={projects} solo={solo} rows={actions.rows} place={place} /></div>
    </Work>
    {actions.dialogs}
  </LookFrame>;
}

export const updateId = (item: Notice) => `update:${item.kind}:${item.id}`;
/** A piece of news in full. */
export function UpdateLook({ id, groups, close, place }: { id: string; groups?: UpdateGroup[]; close: () => void; place: (thread: string) => string }) {
  const group = groups?.find((item) => item.items.some((notice) => updateId(notice) === id));
  const notice = group?.items.find((item) => updateId(item) === id) ?? group?.items[0];
  const thread = notice && noticeThread(notice);
  const chat = notice && "chatId" in notice && notice.chatId;
  const reason = notice ? plainReason(notice.text) : undefined;
  const link = { variant: "outline", size: "sm", nativeButton: false } as const;
  return <LookFrame id={id} label="Update" close={close}>
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4.5 pt-2 pb-4.5" data-thin>
      {groups === undefined ? <Skeleton className="h-24" /> : !notice || !group ? <p role="status" className="text-muted-foreground">This update was marked read or is no longer available.</p> : <>
        <h1 className="text-[1.0625rem] leading-6 font-semibold [overflow-wrap:anywhere]">{group.title}{group.count > 1 && <span className="ml-1.5 font-normal text-muted-foreground tabular-nums">· {group.count} times</span>}</h1>
        {reason && notice.kind !== "job-result" && notice.kind !== "watch" && reason !== firstLine(notice.text) && <p>{reason}</p>}
        <div className="[&_.prose-chat]:text-sm" data-update-details><Markdown text={notice.text} /></div>
        <div className="flex flex-wrap gap-1.5">
          <MarkUpdateRead notices={group.items} />
          {thread && <Button {...link} render={<Link href={place(thread)} />}>Open related work</Button>}
          {chat && <Button {...link} render={<Link href={`/chat/${chat}`} />}>Open chat</Button>}
          {notice.kind === "watch" && <Button {...link} render={<a href={notice.url} target="_blank" rel="noopener noreferrer" />}>Open page</Button>}
          {notice.kind === "delivery" && <Button {...link} render={<Link href="/settings/notifications" />}>Notification settings</Button>}
        </div>
        {notice.kind === "delivery" && <p className="text-xs text-muted-foreground">Marking this read does not resend the message. Check the destination before sending again.</p>}
      </>}
    </div>
  </LookFrame>;
}
