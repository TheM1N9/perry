"use client";

import {
  BrainIcon, EyeIcon, GlobeIcon, HammerIcon, HourglassIcon, ImageIcon, RefreshCwIcon, SearchIcon, SquareIcon, SquarePenIcon, TerminalIcon, type LucideIcon,
} from "lucide-react";
import { Fragment, useRef, useState, type ReactNode } from "react";
import { useInView } from "motion/react";
import { useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ChatAgent, Work, WorkStep } from "@/convex/dashboard";
import { tickText } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import { WorkLogBlock, WorkLogButton, WorkLogDetails, WorkLogList } from "./work-log";
import { StepDetail } from "./step-card";
import { NativePlan } from "./plan";
import { Markdown } from "./markdown";
import { AgentRow, AgentRows } from "./agents";
import { summarize } from "@/convex/lib/activity";

export type { Work };

/** A turn's runs as one: a message sent while a reply works joins it as a run of its own. `runIds` are all of them. */
export type Turn = Work & { runIds: Id<"runs">[] };

/** A turn saves its reply just before it ends its runs (codex.ts, markFinalized); this is room to spare. */
const SAVED_BEFORE_END_MS = 1_000;
/** How long a run that ended stays up waiting for its reply to reach the page; one that never comes (a quiet job) goes then. */
export const LANDING_MS = 5_000;
/** How long a message waits in Perry's queue before the chat says it is waiting for a free slot, not working. */
export const SLOT_NOTICE_MS = 1_500;

/**
 * Runs that went as one turn: one, from the first start to the last end, with
 * the steps of all of them. Only one of a turn's runs takes steps (the
 * others are messages that joined it), so its summary stands for the turn.
 */
export function together(runs: Work[]): Turn | undefined {
  if (runs.length < 2) return runs[0] && { ...runs[0], runIds: [runs[0].runId] };
  // The first run names the turn (its runId keys the turn's fold, live and after), and the turn runs while any of its runs does.
  runs = [...runs].sort((a, b) => a.startedAt - b.startedAt);
  const ends = runs.map((run) => run.finishedAt);
  const status = runs.some((run) => run.status === "running") ? "running" : runs.find((run) => run.status !== "ok")?.status ?? "ok";
  const stepped = runs.filter((run) => run.stepCount > 0);
  return {
    ...runs[0]!,
    runIds: runs.map((run) => run.runId),
    status,
    startedAt: Math.min(...runs.map((run) => run.startedAt)),
    finishedAt: ends.every((end) => end !== undefined) ? Math.max(...(ends as number[])) : undefined,
    stepCount: stepped.reduce((sum, run) => sum + run.stepCount, 0),
    summary: stepped.length === 1 ? stepped[0]!.summary : undefined,
    stopped: runs.some((run) => run.stopped) ? true : undefined,
  };
}

/**
 * A chat's runs beside the replies they wrote: the work above each reply, what is still going (or just ended, its reply
 * on its way to the page), and what failed with no reply. It reads the clock, so it is worked out again at LANDING_MS.
 */
export function pairWork(runs: Work[], messages: Array<{ id: string; role: string; createdAt: number; runId?: string; pending?: boolean }>) {
  const now = Date.now();
  const replies = messages.filter((message) => message.role === "assistant" && !message.pending);
  // Each message is a run of its own, and one sent while a reply works joins that reply's turn: several runs
  // can go with one reply. A turn saves its reply before it ends its runs, so a finished run goes with the
  // last reply saved while it ran; a message that waited for a turn of its own then gets that turn's reply.
  const groups = new Map<string, Work[]>();
  for (const run of runs) {
    // Prefer the saved run id; older messages fall back to the time they were saved.
    if (run.status === "running" || run.finishedAt === undefined) continue;
    const reply = [...replies].reverse().find((message) => message.runId === run.runId) ?? [...replies].reverse().find((message) => message.createdAt >= run.startedAt && message.createdAt <= run.finishedAt! + SAVED_BEFORE_END_MS);
    if (reply) groups.set(reply.id, [...groups.get(reply.id) ?? [], run]);
  }
  const workOf = new Map<string, Turn>();
  for (const [id, group] of groups) {
    const merged = together(group);
    if (merged) workOf.set(id, merged);
  }
  // A run that ended well and whose reply is not in the chat yet stays up until it is: the two come
  // from different reads, a moment apart, and the steps would blink out in between.
  const paired = new Set([...groups.values()].flat());
  const landing = runs.filter((run) => run.status === "ok" && !run.compact && !paired.has(run) && now - (run.finishedAt ?? 0) < LANDING_MS);
  // A turn that failed before it could reply has no reply to sit above: its steps stay where its reply would have been.
  const lastReply = replies.at(-1)?.createdAt ?? 0;
  const failed = runs.filter((run) => run.status !== "ok" && run.status !== "running" && !paired.has(run) && run.startedAt > lastReply);
  // A /compact is not a reply: the end of the timeline says it is going on (nowLines).
  const running = runs.filter((run) => run.status === "running" && !run.compact);
  // The latest /compact, said at the end of the timeline while it runs, and after until a reply comes.
  const compaction = [...runs].reverse().find((run) => run.compact);
  return { workOf, liveWork: together([...running, ...landing]), failedWork: together(failed), compaction, lastReply };
}

const NO_AGENTS: ChatAgent[] = [];

/** How long something took, the way a step says it: "<1s", "12s", "1m 5s". */
export function took(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 1) return "<1s";
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function Spinner() {
  return <span className="size-3.5 shrink-0 rounded-full border-2 border-primary/25 border-t-primary motion-safe:animate-spin motion-reduce:animate-pulse" aria-hidden />;
}

/** A running time, written by the shared second (lib/format.ts, tickText), so nothing around it renders each second. */
function Ticking({ since, live = true, className }: { since: number; live?: boolean; className?: string }) {
  return <span className={cn("nums", className)} ref={tickText((now) => took(Math.max(0, now - since)), live)} />;
}

/** What kind of step it was, by its look: a terminal for a command, a pen for a change, an eye for reading. */
function kindIcon(step: Pick<WorkStep, "kind" | "pose">): LucideIcon {
  switch (step.kind) {
    case "command": return TerminalIcon;
    case "fileChange": return SquarePenIcon;
    case "webSearch": return GlobeIcon;
    case "imageGeneration": return ImageIcon;
    case "reasoning": return BrainIcon;
  }
  switch (step.pose) {
    case "reading": return EyeIcon;
    case "searching": return SearchIcon;
    case "remembering": case "thinking": return BrainIcon;
    case "typing": return SquarePenIcon;
    case "drawing": return ImageIcon;
    case "waiting": return HourglassIcon;
    default: return HammerIcon;
  }
}

/** Where a step stands in a turn's list: a step a stopped run left open is over, and did not finish either. */
type StepState = "running" | "waiting" | "done" | "failed" | "stopped";

function stepState(step: WorkStep, live: boolean, held: boolean): StepState {
  if (step.status === "error" || step.status === "declined") return "failed";
  if (step.status !== "running") return "done";
  return !live ? "stopped" : held ? "waiting" : "running";
}

function StepEntry({ step, live, held, unresponsive }: { step: WorkStep; live: boolean; held: boolean; unresponsive: boolean }) {
  const [open, setOpen] = useState(false);
  const state = stepState(step, live, held || unresponsive);
  const Icon = state === "waiting" ? HourglassIcon : kindIcon(step);
  const why = state === "failed" ? (step.status === "declined" ? "Declined" : "Failed")
    : state === "stopped" ? "Stopped" : state === "waiting" ? (unresponsive ? "Waiting for your computer to reconnect" : "Waiting for your approval") : "";
  const label = step.kind === "reasoning" ? state === "running" ? "Thinking" : "Thought" : state === "running" || state === "waiting" ? step.label : step.done;
  return <div data-step={step.label} data-status={state === "stopped" || state === "waiting" ? state : step.status} data-kind={step.kind}>
    <WorkLogButton aria-expanded={open} onClick={() => setOpen(!open)}
      icon={<Icon className={cn("size-4", state === "failed" ? "text-destructive" : "text-muted-foreground")} aria-hidden />}
      label={<span className={cn("block truncate", state === "running" && "shimmer motion-reduce:shimmer-none")}>{label}{why && <span className="sr-only">{`, ${why}`}</span>}</span>}
      trailing={state === "running" ? <Ticking since={step.startedAt} className="shrink-0 text-xs text-muted-foreground" /> : step.durationMs !== undefined ? <span className="nums shrink-0 text-xs text-muted-foreground">{took(step.durationMs)}</span> : undefined} />
    {open && <WorkLogDetails followLive={state === "running"}><StepDetail id={step.id} /></WorkLogDetails>}
  </div>;
}

/** T3's compact group stays the same disclosure as tools start and finish. */
function ToolGroup({ steps, live, held, unresponsive }: { steps: WorkStep[]; live: boolean; held: boolean; unresponsive: boolean }) {
  const [open, setOpen] = useState(false);
  const active = live ? [...steps].reverse().find((step) => step.status === "running") : undefined;
  const tools = steps.filter((step) => step.kind !== "reasoning");
  const summary = summarize(tools, { sentence: true }) || "Thought";
  const Icon = active ? kindIcon(active) : tools.length ? kindIcon(tools[0]) : BrainIcon;
  const label = active && !open ? active.kind === "reasoning" ? "Thinking" : active.label : summary;
  const failed = steps.some((step) => step.status === "error" || step.status === "declined");
  return <div className="min-w-0 text-muted-foreground" data-tool-group>
    <WorkLogButton aria-label={failed ? `${label}, tool call failed` : undefined} aria-expanded={open} onClick={() => setOpen(!open)} icon={<Icon className={cn("size-4", failed && "text-destructive")} aria-hidden />}
      label={<span className={cn("block truncate", active && !held && !unresponsive && "shimmer motion-reduce:shimmer-none")}>{label}</span>} />
    {open && <WorkLogDetails kind="panel"><WorkLogList><div data-work-steps>{steps.map((step) => <StepEntry key={step.id} step={step} live={live} held={held} unresponsive={unresponsive} />)}</div></WorkLogList></WorkLogDetails>}
  </div>;
}

/** The runner's trace marks a snapshot it cut at 32 KB with this (runner/trace.ts, truncate). */
const TRUNCATED = "... [truncated]";

/**
 * Whether a commentary step is the reply itself: the same words, or, while it streams, a snapshot a little behind or
 * ahead of them (the trace and the stream save on their own clocks), or the first 32 KB of a long one. Shown, it would
 * repeat the reply above itself.
 */
function isReplyCopy(step: string | undefined, reply: string) {
  const text = step?.trim();
  const words = reply.trim();
  if (!text || !words) return false;
  const kept = text.endsWith(TRUNCATED) ? text.slice(0, -TRUNCATED.length) : text;
  return words.startsWith(kept) || text.startsWith(words);
}

/** A run's timeline as the chat shows it: steps grouped, updates as text, the step going on live. Also a Board thread's turns (screens/board.tsx). */
/** `agent`: one sub-agent's steps of these runs (a Board sub-agent's pane); without it, the turn's own. */
export function RunSteps({ runIds, live = false, held = false, unresponsive = false, omitText, streamsReply = false, agent, agents = NO_AGENTS, from, before }: {
  runIds: Id<"runs">[]; live?: boolean; held?: boolean; unresponsive?: boolean; omitText?: string;
  /** The reply's own words stream below these steps (the chat), so a commentary that is that reply is not shown twice. */
  streamsReply?: boolean; agent?: string; from?: number; before?: number;
  /**
   * The agents these runs started, each a row of its own among the steps where it was started, outside any group of
   * steps, so it shows however the steps are folded. Only those started between `from` and `before`.
   */
  agents?: ChatAgent[];
}) {
  const { dashboardKey } = useSession();
  const container = useRef<HTMLDivElement>(null);
  const visible = useInView(container, { margin: "600px 0px" });
  const { value: fetched, unavailable } = useOptionalQuery(api.dashboard.getRunSteps, visible || (live && before === undefined) ? { key: dashboardKey, runIds, ...(agent ? { agent } : {}) } : "skip");
  const identity = `${runIds.join(":")}${agent ? `@${agent}` : ""}`;
  const cached = useRef<{ identity: string; steps: WorkStep[] } | undefined>(undefined);
  if (fetched !== undefined) cached.current = { identity, steps: fetched };
  const steps = fetched ?? (cached.current?.identity === identity ? cached.current.steps : undefined);
  const launched = agents.filter((item) => (from === undefined || item.startedAt >= from) && (before === undefined || item.startedAt < before));
  // Steps not read yet (out of view, or loading) still show the agents: they are what the turn is doing.
  if (steps === undefined) return <div ref={container}>{unavailable
    ? <p className="py-2 text-sm text-muted-foreground" role="status">Activity is temporarily unavailable.</p>
    : <Skeleton className="my-2 h-4 w-2/3" role="status" aria-label="Loading activity" />}
    {launched.length > 0 && <AgentRows agents={launched} />}</div>;
  const groups: Array<{ id: string; text: string } | { id: string; steps: WorkStep[] } | { id: string; plan: WorkStep } | { id: string; agent: ChatAgent }> = [];
  // Oldest first, each placed before the first step that began after it.
  const waiting = [...launched].sort((a, b) => a.startedAt - b.startedAt);
  const latestPlan = [...steps].reverse().find((step) => step.kind === "plan")?.id;
  // In the chat, live with no words streamed yet, a trailing commentary is the reply arriving ahead of its own stream:
  // it shows as the reply a moment later, not as a step first. Followed by another step, it is real commentary and
  // shows. Where no reply streams (the Board), every commentary shows.
  const last = steps.at(-1);
  const omitted = omitText?.trim() ? [...steps].reverse().find((step) => step.kind === "commentary" && isReplyCopy(step.text, omitText))?.id
    : live && streamsReply && last?.kind === "commentary" ? last.id : undefined;
  let previous: { id: string; steps: WorkStep[] } | undefined;
  for (const step of steps) {
    if ((from !== undefined && step.startedAt < from) || (before !== undefined && step.startedAt >= before)) continue;
    while (waiting.length && waiting[0]!.startedAt <= step.startedAt) {
      const item = waiting.shift()!;
      groups.push({ id: `agent:${item.id}`, agent: item });
      previous = undefined;
    }
    if (step.kind === "plan") {
      previous = undefined;
      if (step.id === latestPlan && step.text?.trim()) groups.push({ id: "native-plan", plan: step });
    } else if (step.kind === "commentary") {
      previous = undefined;
      const text = step.text?.trim();
      if (!text || step.id === omitted) continue;
      groups.push({ id: step.id, text });
    } else if (previous) {
      previous.steps.push(step);
    } else {
      previous = { id: step.id, steps: [step] };
      groups.push(previous);
    }
  }
  for (const item of waiting) groups.push({ id: `agent:${item.id}`, agent: item });
  return <div ref={container} className="min-w-0 pt-2" data-work-timeline>
    {groups.map((group) => <Fragment key={group.id}>{"agent" in group ? <AgentRow agent={group.agent} /> : "plan" in group
      ? <NativePlan text={group.plan.text ?? ""} active={live} /> : "text" in group
      ? <div className="py-2" data-commentary data-cite-text><Markdown text={group.text} /></div>
      : <WorkLogBlock><ToolGroup steps={group.steps} live={live} held={held} unresponsive={unresponsive} /></WorkLogBlock>}</Fragment>)}
  </div>;
}

export function workLabel(work: Turn, state: "done" | "failed"): string {
  const time = took(Math.max(0, (work.finishedAt ?? work.startedAt) - work.startedAt));
  return `Worked for ${time}`;
}

export function WorkSummary({ work, state = "done", omitText, from, agents }: { work: Turn; state?: "done" | "failed"; omitText?: string; from?: number; agents?: ChatAgent[] }) {
  return <div className="mb-4" data-work data-work-state={state} data-run={work.runId}>
    <p className="nums border-b border-border/60 px-1 pb-2 pt-1 text-sm leading-relaxed text-muted-foreground">{workLabel(work, state)}</p>
    <RunSteps runIds={work.runIds} omitText={omitText} from={from} agents={agents} />
  </div>;
}

/** A reply you stopped: said quietly (it is not a failure), with Retry to have it written again. */
export function Interrupted({ detail, onRetry, busy = false }: { detail?: string; onRetry?: () => void; busy?: boolean }) {
  return <div role="status" className="flex items-center gap-3 py-3 text-sm text-muted-foreground" data-run-interrupted>
    <span className="h-px min-w-4 flex-1 bg-border/60" aria-hidden />
    <span className="flex min-w-0 items-center gap-2"><SquareIcon className="size-3.5 shrink-0" aria-hidden /><span>Stopped{detail && <span> · {detail}</span>}</span>
      {onRetry && <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={onRetry}><RefreshCwIcon />Retry</Button>}</span>
    <span className="h-px min-w-4 flex-1 bg-border/60" aria-hidden />
  </div>;
}

/**
 * The reply on its way, from the moment its message is sent: "Working for 12s" over its steps. Before its engine's turn
 * has begun there are no steps yet, and `status` says where the message is ("Connecting to Claude"); the header is the
 * same one throughout, timed from `since` (the send), so it carries on into the steps without a jump. `paused`: it
 * waits for something outside it (a free slot, a usage reset), and says "Waiting for" rather than "Working for".
 */
export function LiveWork({ work, state, omitText, from, since, status, agents }: {
  work?: Turn; state: "working" | "paused" | "waiting" | "unresponsive"; omitText?: string; from?: number; since?: number; status?: ReactNode; agents?: ChatAgent[];
}) {
  const start = since ?? work?.startedAt;
  const time = start === undefined ? null : <> for <Ticking since={start} /></>;
  return <div className="mb-4" data-work data-work-state={state} data-run={work?.runId}>
    <p className="nums border-b border-border/60 px-1 pb-2 pt-1 text-sm leading-relaxed text-muted-foreground" data-work-header>
      {state === "unresponsive" ? "Computer unresponsive" : state === "waiting" ? "Waiting for your approval" : <>{state === "paused" ? "Waiting" : "Working"}{time}</>}
    </p>
    {work && <RunSteps runIds={work.runIds} live held={state === "waiting"} unresponsive={state === "unresponsive"} omitText={omitText} streamsReply from={from} agents={agents} />}
    {status}
  </div>;
}
