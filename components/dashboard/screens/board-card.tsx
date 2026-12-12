"use client";

import Link from "next/link";
import { ActivityIcon, ChevronRightIcon, ClockIcon, EyeIcon, HeartPulseIcon, MessageSquareIcon, TargetIcon, type LucideIcon } from "lucide-react";
import { createContext, memo, useContext, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import type { BoardStatus, BoardThread, BoardWaiting } from "@/convex/board";
import { SYSTEM_PROMPT } from "@/convex/lib/plain";
import { tickText, useNow } from "@/lib/format";
import { cn } from "@/lib/utils";
import { PerryMark } from "../common";
import { ProviderIcon } from "../provider-icon";
import { AnswerButton, boxKey, GARBLED, WriteBox, type Answer } from "./board-answers";
import { actor, agentName, ahead, firstLine, firstSentence, isLive, KIND, longAge, LONG_WAIT_MS, short, standing, STATUS_LABEL } from "./board-lib";
import { StatusRing } from "./board-status";

/*
 * One piece of work, as a card in a column or a row in the list. The title's link covers it; the footer has a fixed
 * place for who does it, then the words that give way to its answers on hover or keyboard focus, then its age, which
 * always stays: nothing on a card moves when the pointer arrives. Where there is no hover the answers have a row of
 * their own (globals.css, under "The Board").
 */

/** What a card can ask of the Board around it. One stable object, so a card redraws only when its own work changes. */
export type Deck = {
  answersOf: (thread: BoardThread, waiting: BoardWaiting | undefined, open: string) => Answer[];
  /** The card was clicked: opens it on this page, selects it (⌘ or Ctrl), or lets the link go where it leads. */
  open: (event: ReactMouseEvent, thread: BoardThread) => void;
  /** A link on the card leads away from the Board, which keeps its place. */
  leave: (event: ReactMouseEvent, thread: BoardThread) => void;
  /** Resolves once it went through or failed; `keyboard`: pressed with a key, so the focus moves on to the next card. */
  press: (thread: BoardThread, waiting: BoardWaiting | undefined, answer: Answer, keyboard: boolean) => Promise<void>;
  /** A reply is on its way, went, or its box was closed. */
  sending: (id: string) => void;
  wrote: (thread: BoardThread, waiting: BoardWaiting | undefined) => void;
  unwrite: (id: string) => void;
  toggleAgents: (id: string) => void;
  drag: (move: Dragging | null) => void;
};
/** A card being dragged, and the one column that takes it. */
export type Dragging = { thread: BoardThread; waiting?: BoardWaiting; answer: Answer; to: BoardStatus };
export const DeckContext = createContext<Deck | null>(null);

const Now = createContext(0);
/** The time for every card under it, from one timer: what reads it (an age's colour, a schedule's countdown) redraws by itself, the cards don't. */
export function CardClock({ children }: { children: ReactNode }) {
  return <Now.Provider value={useNow()}>{children}</Now.Provider>;
}

const KIND_ICON: Partial<Record<BoardThread["kind"], LucideIcon>> = { goal: TargetIcon, chat: MessageSquareIcon, job: ClockIcon, watch: EyeIcon, heartbeat: ActivityIcon };

/** Who does it: the agent's logo, Perry's face for a task with no agent recorded, else what kind of thing it is. */
export function Who({ thread, className }: { thread: BoardThread; className?: string }) {
  if (thread.holder?.engine) return <ProviderIcon engine={thread.holder.engine} className={cn("size-3.5", className)} />;
  const Icon = thread.system ? HeartPulseIcon : KIND_ICON[thread.kind];
  return Icon ? <Icon aria-hidden className={cn("size-3.5 text-muted-foreground", className)} /> : <PerryMark art="xs" className={cn("size-4", className)} />;
}
/** Who, in a word: "Claude" for Claude Code. An opened item's Agent says the whole name. */
export const whoName = (thread: BoardThread) => agentName(thread.holder)?.replace(/ (Code|Build|CLI)$/, "") ?? (thread.kind === "task" || thread.kind === "agent" ? "Perry" : KIND[thread.kind]);

/** Labels that say more than their column does: a done card that was stopped, a schedule that is paused. */
const TOLD = new Set(["Paused", "Stopped", "Cancelled", "Interrupted", "Rejected", "Snoozed", "Retrying", "Stopping", "Waiting for reset", "Waiting on tasks", "Computer not responding"]);

/** The line under the title: the question, why it failed, or where it stands. */
export function lineOf(thread: BoardThread, waiting?: BoardWaiting, now = Date.now()): string | undefined {
  const need = waiting?.need ?? thread.need;
  if (need) return need.garbled ? GARBLED : need.question;
  if (thread.fix) return firstSentence(thread.fix.reason);
  if (thread.status === "queued" && thread.inLine) return thread.inLine === 1 ? "Next in line" : `${thread.inLine} in line`;
  if (thread.nextAt && thread.status !== "failed") return `Next run in ${ahead(thread.nextAt - now)}${thread.now ? ` · ${firstLine(thread.now)}` : ""}`;
  const ask = SYSTEM_PROMPT.test(thread.ask) ? undefined : firstLine(thread.ask);
  return thread.now ?? (ask === thread.title ? undefined : ask);
}

/** The same line on a card, where a countdown keeps counting. */
function Line({ thread, waiting }: { thread: BoardThread; waiting?: BoardWaiting }) {
  return lineOf(thread, waiting, useContext(Now));
}

const ageAt = (thread: BoardThread, waiting?: BoardWaiting) => waiting?.at ?? (isLive(thread) ? thread.runningSince ?? thread.startedAt : thread.updatedAt);
const ageWords = (thread: BoardThread, waiting: BoardWaiting | undefined, now: number) => {
  const long = longAge(now - ageAt(thread, waiting));
  return waiting ? `Waiting ${long}` : isLive(thread) ? `Started ${long} ago` : `Changed ${long} ago`;
};
/** The whole of what the card cuts short, on its link, which covers it: said as it is when the pointer arrives. */
const tell = ({ thread, waiting, solo }: CardProps) => (event: { currentTarget: HTMLElement }) => {
  event.currentTarget.title = [thread.title, lineOf(thread, waiting), thread.progress?.next && `Next: ${thread.progress.next}`, `${thread.holder?.engine ? actor(thread.holder, solo) : whoName(thread)} · ${ageWords(thread, waiting, Date.now())}`].filter(Boolean).join("\n");
};

/** How long it has waited, run or sat, ticking over by itself without redrawing the card. */
export function CardAge({ thread, waiting, changed, ring }: { thread: BoardThread; waiting?: BoardWaiting; changed?: boolean; ring?: BoardStatus }) {
  const status = standing(thread, waiting);
  const at = ageAt(thread, waiting);
  const now = useContext(Now);
  const waited = now - at;
  return <span className={cn("flex shrink-0 items-center justify-end gap-1.5 text-xs text-muted-foreground tabular-nums", status === "waiting" && waited >= LONG_WAIT_MS && "text-warning")}
    title={ageWords(thread, waiting, now)} data-age={status === "waiting" && waited >= LONG_WAIT_MS ? "long" : ""}>
    {changed && <><span aria-hidden className="size-1.5 rounded-full bg-primary" /><span className="sr-only">New</span></>}
    {ring && <><StatusRing status={ring} className="size-3" /><span className="sr-only">{STATUS_LABEL[ring]}</span></>}
    <span ref={tickText((now) => short(now - at))} />
  </span>;
}

export type CardProps = {
  thread: BoardThread;
  /** What waits on the owner: its own question, or one of its agents', whose title is `asker`. */
  waiting?: BoardWaiting; asker?: string;
  project?: string; href: string;
  /** Answered or removed, and on its way out: it folds away, and comes back on Undo. */
  gone?: boolean;
  selected?: boolean; looked?: boolean; current?: boolean;
  /** The box open in it, by its boxKey: one for an earlier question does not open for the next. */
  writing?: string;
  changed?: boolean;
  agents?: BoardThread[]; agentsWaiting?: string; expanded?: boolean;
  /** Grouped by something other than status, the card says how it stands. */
  showStatus?: boolean;
  /** Beside an open item: the title and footer alone. */
  plain?: boolean;
  /** One computer: its name is left out of who did the work. */
  solo?: boolean;
};

/** The same work, told the same way: agents are compared one by one, since the list around them is made anew. */
function same(a: CardProps, b: CardProps) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as Array<keyof CardProps>);
  for (const key of keys) {
    if (key === "agents") {
      if (a.agents?.length !== b.agents?.length || a.agents?.some((agent, index) => agent !== b.agents![index])) return false;
    } else if (a[key] !== b[key]) return false;
  }
  return true;
}

/** The moves that are a single decision, by dragging: a result onto Done accepts it, a failure onto Queued (a schedule's onto Working) tries again. */
const DROP: Record<string, BoardStatus> = { accept: "done", retry: "queued", run: "working" };

function useCard({ thread, waiting, href, writing, plain, showStatus }: CardProps) {
  const deck = useContext(DeckContext)!;
  const answers = plain ? [] : deck.answersOf(thread, waiting, href);
  const write = writing ? answers.find((answer): answer is Extract<Answer, { kind: "write" }> => answer.kind === "write" && boxKey(answer) === writing) : undefined;
  return { deck, answers, write, move: write || showStatus ? undefined : answers.find((answer) => DROP[answer.id]) };
}

const meta = (thread: BoardThread, project?: string) => [
  whoName(thread), thread.holder?.engine && thread.kind !== "task" && thread.kind !== "agent" && !project ? KIND[thread.kind] : "", TOLD.has(thread.label) ? thread.label : "", project,
].filter(Boolean).join(" · ");

export const WorkCard = memo(function WorkCard(props: CardProps) {
  const { thread, waiting, asker, project, href, gone, selected, looked, current, changed, agents, agentsWaiting, expanded, showStatus, plain } = props;
  const { deck, answers, write, move } = useCard(props);
  const status = standing(thread, waiting);
  const line = lineOf(thread, waiting);
  const progress = thread.kind === "goal" && thread.progress?.total ? thread.progress : undefined;
  return <li data-card={thread.id} data-status={status} data-gone={gone || undefined} inert={gone}
    className="grid grid-rows-[1fr] transition-[grid-template-rows,opacity] duration-200 ease-out data-gone:grid-rows-[0fr] data-gone:opacity-0 motion-reduce:transition-none">
    <div className="min-h-0 min-w-0 pb-1.5 in-data-gone:overflow-hidden in-data-gone:pb-0">
      <article data-selected={selected || undefined} data-looked={looked || undefined} data-current={current || undefined} data-surface draggable={move ? true : undefined}
        onDragStart={move ? (event) => { if ((event.target as Element).closest?.("[data-agent-rows]")) return; event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", thread.title); deck.drag({ thread, waiting, answer: move, to: DROP[move.id] }); } : undefined}
        onDragEnd={move ? () => deck.drag(null) : undefined}
        className={cn("relative rounded-lg border px-2.5 pt-2 pb-1.5 text-card-foreground", move && "cursor-grab active:cursor-grabbing")}>
        <h3 className="line-clamp-2 text-sm leading-[1.1875rem] font-medium [overflow-wrap:anywhere]">
          <Link href={href} scroll={false} prefetch={false} aria-current={current ? "true" : undefined} data-card-link onPointerEnter={tell(props)} onClick={(event) => deck.open(event, thread)}
            className="outline-none after:absolute after:inset-0 after:rounded-lg">{thread.title}</Link>
        </h3>
        {!plain && (progress ? <GoalProgress progress={progress} className="mt-1.5" />
          : line && <p data-line {...(waiting || thread.need ? { "data-need-question": "" } : {})}
            className={cn("mt-0.75 text-[0.8125rem] leading-[1.0625rem] [overflow-wrap:anywhere]", waiting || thread.need ? "line-clamp-2 text-foreground/85" : "text-muted-foreground", waiting?.kind === "approval" ? "line-clamp-none" : status === "review" || status === "working" || status === "done" ? "line-clamp-1" : "line-clamp-2")}>
            {asker && <span className="text-muted-foreground">{asker}: </span>}{isLive(thread) && !waiting ? <span className="shimmer motion-reduce:shimmer-none"><Line thread={thread} waiting={waiting} /></span> : <Line thread={thread} waiting={waiting} />}
          </p>)}
        {write ? <WriteBox key={boxKey(write)} id={thread.id} answer={write} autoFocus className="relative z-10 mt-2 mb-1" onSending={() => deck.sending(thread.id)} onSent={() => deck.wrote(thread, waiting)} onCancel={() => deck.unwrite(thread.id)} />
          : <div className="mt-1.25 grid min-h-6 grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-1.5" data-foot>
            <span className="grid size-4 place-items-center" data-who><Who thread={thread} /></span>
            <span className="pointer-events-none truncate text-xs text-muted-foreground [grid-area:1/2]" data-meta>{meta(thread, project)}</span>
            {answers.length > 0 && <span className="relative z-10 flex gap-1 justify-self-start [grid-area:1/2]" role="group" aria-label={`Answer: ${thread.title}`} data-quick-actions>
              <CardAnswers thread={thread} waiting={waiting} answers={answers} />
            </span>}
            <CardAge thread={thread} waiting={waiting} changed={changed} ring={showStatus ? status : undefined} />
          </div>}
        {agents && agents.length > 0 && !plain && <div className="pointer-events-none relative z-10 mt-0.5 text-xs *:pointer-events-auto" data-agents={agents.length}><AgentsToggle thread={thread} agents={agents} waiting={agentsWaiting} expanded={expanded} />{expanded && <AgentRows thread={thread} agents={agents} waiting={agentsWaiting} />}</div>}
      </article>
    </div>
  </li>;
}, same);

/** A goal's milestones as a bar, then the next one. */
export function GoalProgress({ progress, className }: { progress: NonNullable<BoardThread["progress"]>; className?: string }) {
  return <div className={cn("space-y-0.5", className)} data-goal-progress>
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <span className="h-1 flex-1 overflow-hidden rounded-full bg-foreground/12" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done} aria-label="Milestones reached">
        <span className="block h-full rounded-full bg-foreground/65" style={{ width: `${(progress.done / progress.total) * 100}%` }} />
      </span>
      <span className="tabular-nums">{progress.done} of {progress.total}</span>
    </div>
    {progress.next && <p className="truncate text-[0.8125rem] leading-[1.0625rem] text-muted-foreground" title={progress.next} data-goal-next>Next: {progress.next}</p>}
  </div>;
}

/** The answers on a card. While one is on its way the others wait, so nothing is answered twice. */
function CardAnswers({ thread, waiting, answers }: { thread: BoardThread; waiting?: BoardWaiting; answers: Answer[] }) {
  const deck = useContext(DeckContext)!;
  const [busy, setBusy] = useState("");
  return answers.map((answer) => <AnswerButton key={answer.id} answer={answer} busy={busy === answer.id} disabled={Boolean(busy)} onGo={(event) => deck.leave(event, thread)} onPress={async (event) => {
    if (busy) return;
    setBusy(answer.id);
    await deck.press(thread, waiting, answer, event.detail === 0);
    setBusy("");
  }} />);
}

/** "3 agents · 2 running": how a parent's agents stand, in a few words. */
export function agentsWord(agents: BoardThread[], waiting = 0) {
  const count = (status: BoardStatus) => agents.filter((agent) => agent.status === status).length;
  return [agents.length === 1 ? "1 agent" : `${agents.length} agents`, count("working") ? `${count("working")} running` : "", waiting ? `${waiting} ${waiting === 1 ? "needs" : "need"} you` : "", count("failed") ? `${count("failed")} failed` : ""].filter(Boolean).join(" · ");
}

type Agents = { thread: BoardThread; agents: BoardThread[]; waiting?: string };
const askingIn = (waiting?: string) => new Set(waiting ? waiting.split(" ") : []);
/** How the agents its turns started stand; pressed, they show. */
function AgentsToggle({ thread, agents, waiting, expanded = false }: Agents & { expanded?: boolean }) {
  const deck = useContext(DeckContext)!;
  return <button type="button" aria-expanded={expanded} data-agents-toggle onClick={() => deck.toggleAgents(thread.id)}
    className="flex h-6 shrink-0 items-center gap-1 rounded-sm text-xs whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
    <ChevronRightIcon aria-hidden className={cn("size-3 transition-transform motion-reduce:transition-none", expanded && "rotate-90")} />{agentsWord(agents, askingIn(waiting).size)}
  </button>;
}

const AGENTS = 10;
/** A line for each agent, leading to its own chat. */
function AgentRows({ thread, agents, waiting }: Agents) {
  const deck = useContext(DeckContext)!;
  const [shown, setShown] = useState(AGENTS);
  const asking = askingIn(waiting);
  return <ul aria-label={`Agents of ${thread.title}`} className="text-xs" data-agent-rows>
    {agents.slice(0, shown).map((agent) => <li key={agent.id} data-agent={agent.id}>
      <Link href={agent.chatId ? `/chat/${agent.chatId}` : agent.href} prefetch={false} title={agent.title} onClick={(event) => deck.leave(event, thread)} className="flex min-h-6.5 items-center gap-1.75 rounded-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <StatusRing status={asking.has(agent.id) ? "waiting" : agent.status} className="size-3" /><span className="sr-only">{STATUS_LABEL[asking.has(agent.id) ? "waiting" : agent.status]}: </span>
        <span className="min-w-0 flex-1 truncate">{agent.title}</span>
        <span className="shrink-0 text-muted-foreground tabular-nums">{agent.finishedAt !== undefined ? short(agent.finishedAt - agent.startedAt).replace("now", "<1m") : <span ref={tickText((now) => short(now - agent.startedAt))} />}</span>
      </Link>
    </li>)}
    {agents.length > shown && <li><button type="button" className="h-6 rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setShown(shown + AGENTS)}>Show {Math.min(AGENTS, agents.length - shown)} more</button></li>}
  </ul>;
}

/** The same work on one line, in the list. */
export const WorkRow = memo(function WorkRow(props: CardProps) {
  const { thread, waiting, asker, project, href, gone, selected, looked, changed, agents, agentsWaiting, expanded } = props;
  const { deck, answers, write } = useCard(props);
  const status = standing(thread, waiting);
  const progress = thread.kind === "goal" && thread.progress?.total ? thread.progress : undefined;
  const steps = progress && `${progress.done} of ${progress.total}${progress.next ? ` · Next: ${progress.next}` : ""}`;
  return <li data-row={thread.id} data-status={status} data-gone={gone || undefined} inert={gone}
    className="grid grid-rows-[1fr] transition-[grid-template-rows,opacity] duration-200 ease-out data-gone:grid-rows-[0fr] data-gone:opacity-0 motion-reduce:transition-none">
    <div className="min-h-0 min-w-0 in-data-gone:overflow-hidden">
      <div data-selected={selected || undefined} data-looked={looked || undefined} data-surface="row"
        className="relative grid min-h-9.5 grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-2.5 rounded-lg px-2.5 @min-[44rem]:grid-cols-[1rem_minmax(0,1fr)_1rem_12.5rem_2.75rem] @min-[70rem]:grid-cols-[1rem_minmax(0,1fr)_1rem_16rem_2.75rem]">
        <span title={STATUS_LABEL[status]}><StatusRing status={status} /><span className="sr-only">{STATUS_LABEL[status]}</span></span>
        <span className="flex min-w-0 items-baseline gap-2.5 @max-[44rem]:flex-col @max-[44rem]:gap-0 @max-[44rem]:py-1.5">
          <Link href={href} scroll={false} prefetch={false} data-card-link onPointerEnter={tell(props)} onClick={(event) => deck.open(event, thread)}
            className="max-w-full truncate font-medium outline-none after:absolute after:inset-0 after:rounded-lg">{thread.title}</Link>
          <span className={cn("min-w-15 flex-[1_10_0] text-[0.8125rem] text-muted-foreground @max-[44rem]:w-full @max-[44rem]:flex-none", waiting?.kind === "approval" ? "[overflow-wrap:anywhere]" : "truncate")} data-line {...(waiting || thread.need ? { "data-need-question": "" } : {})}>{asker && `${asker}: `}{steps ?? <Line thread={thread} waiting={waiting} />}</span>
          {agents && agents.length > 0 && <span className="relative z-10 self-center @max-[44rem]:self-start" data-agents={agents.length}><AgentsToggle thread={thread} agents={agents} waiting={agentsWaiting} expanded={expanded} /></span>}
        </span>
        <span className="grid size-4 place-items-center @max-[44rem]:hidden"><Who thread={thread} /></span>
        <span className="grid min-w-0 items-center @max-[44rem]:col-span-full @max-[44rem]:row-start-2 @max-[44rem]:pl-6.5" data-row-foot>
          <span className="pointer-events-none grid min-w-0 grid-cols-2 gap-2.5 text-xs text-muted-foreground [grid-area:1/1] @max-[44rem]:hidden" data-meta><span className="truncate">{whoName(thread)}{TOLD.has(thread.label) && ` · ${thread.label}`}</span><span className="truncate">{project}</span></span>
          {answers.length > 0 && !write && <span className="relative z-10 flex gap-1 justify-self-start [grid-area:1/1]" role="group" aria-label={`Answer: ${thread.title}`} data-quick-actions>
            <CardAnswers thread={thread} waiting={waiting} answers={answers} />
          </span>}
        </span>
        <span className="@max-[44rem]:col-start-3 @max-[44rem]:row-start-1"><CardAge thread={thread} waiting={waiting} changed={changed} /></span>
      </div>
      {write && <WriteBox key={boxKey(write)} id={thread.id} answer={write} autoFocus className="max-w-2xl pt-1 pr-2.5 pb-2.5 pl-9" onSending={() => deck.sending(thread.id)} onSent={() => deck.wrote(thread, waiting)} onCancel={() => deck.unwrite(thread.id)} />}
      {agents && agents.length > 0 && expanded && <div className="pr-2.5 pb-1.5 pl-9"><AgentRows thread={thread} agents={agents} waiting={agentsWaiting} /></div>}
    </div>
  </li>;
}, same);
