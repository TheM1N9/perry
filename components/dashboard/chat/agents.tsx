"use client";

import Link from "next/link";
import { createContext, memo, useContext, useMemo, type ComponentProps } from "react";
import { BotIcon, ChevronRightIcon } from "lucide-react";
import { useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ChatAgent, ChatSummary } from "@/convex/dashboard";
import { tick, tickText } from "@/lib/format";
import { cn } from "@/lib/utils";
import { boardLink } from "@/lib/board-links";
import { useSession } from "@/lib/session";
import { Skeleton } from "@/components/ui/skeleton";
import { ENGINE_LABELS } from "@/convex/lib/engines";
import { ProviderIcon } from "../provider-icon";
import { took, type Turn } from "./work";
import { PlanChecklist } from "./plan";
import type { Tone } from "../status-indicator";
import { loadAgentSurface } from "./panel/lazy-agent";
import type { AgentTab } from "./panel/store";

/** Opens an agent in the panel beside the chat it is in (chat-screen.tsx); none where there is no such panel. `from`: the link clicked, which gets focus back. */
export const OpenAgent = createContext<((tab: AgentTab, from: HTMLElement) => void) | null>(null);

const agentTab = (agent: ChatAgent): AgentTab => ({ id: agent.kind === "task" ? `task:${agent.id}` : `agent:${agent.id}`, title: agent.title, engine: agent.engine });
export const taskTab = (id: string, title: string): AgentTab => ({ id: `task:${id}`, title });

/**
 * An agent's link: a click opens it in this chat's panel, so the chat stays where it is. It keeps the address of its
 * own chat, or of its task on the Board, for a new tab or window (a modified or middle click).
 */
export function AgentLink({ tab, ...props }: { tab: AgentTab } & ComponentProps<typeof Link>) {
  const open = useContext(OpenAgent);
  return <Link {...props} prefetch={false} data-agent-link={tab.id} onPointerEnter={open ? () => void loadAgentSurface().catch(() => {}) : undefined} onClick={(event) => {
    if (!open || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    open(tab, event.currentTarget);
  }} />;
}

/** Each state's word. "lost": a worker that ended without saying how (shown as failed). */
const STATUS: Record<string, string> = { queued: "Queued", running: "Working", blocked: "Needs you", done: "Completed", failed: "Failed", cancelled: "Stopped", lost: "Lost" };

const isActive = (agent: ChatAgent) => agent.execution?.active ?? (agent.status === "running" || agent.status === "queued");

export function agentsForWork(agents: ChatAgent[], work?: Turn) {
  if (!work) return undefined;
  const matches = agents.filter((agent) => agent.runId ? work.runIds.includes(agent.runId)
    : agent.startedAt >= work.startedAt && agent.startedAt <= (work.finishedAt ?? Infinity));
  return matches.length ? matches : undefined;
}

export function AgentStatus({ agent }: { agent?: ChatSummary["agent"] }) {
  if (!agent) return <span>Agent</span>;
  const active = agent.execution?.active ?? (agent.status === "running" || agent.status === "queued");
  const label = agent.execution?.label ?? STATUS[agent.status];
  const finishedAt = agent.execution ? agent.execution.finishedAt : agent.finishedAt;
  return <span ref={tickText((now) => agent.execution && !active && finishedAt === undefined ? label
    : `${label}${finishedAt !== undefined ? " in" : " for"} ${took(Math.max(0, (finishedAt ?? now) - agent.startedAt))}`, active)} />;
}

/** The label's look for an agent's state: working while it runs or waits its turn. */
function agentTone(status: string, active: boolean): Tone {
  return active ? "working" : status === "blocked" ? "needs-you" : status === "failed" || status === "lost" ? "failed" : status === "done" ? "done"
    : status === "cancelled" ? "stopped" : "working";
}

/** The dot on an agent's avatar, in its state's colour; the word beside it says the same, so colour is never alone. */
const DOT: Record<Tone, string> = {
  working: "bg-sky-500 motion-safe:animate-pulse", "needs-you": "bg-amber-500", failed: "bg-destructive", done: "bg-success/70", stopped: "bg-muted-foreground/60",
};

/** How long, as a screen reader says it: "50 seconds", "1 minute 5 seconds". */
function spokenTook(ms: number): string {
  const seconds = Math.round(ms / 1000);
  const unit = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
  if (seconds < 60) return unit(seconds, "second");
  return `${unit(Math.floor(seconds / 60), "minute")}${seconds % 60 ? ` ${unit(seconds % 60, "second")}` : ""}`;
}

/**
 * An agent the chat started, as T3 Code shows one: its engine's mark with a dot for its state, its title, its state in a
 * word, and how long it has run. The whole row opens it (AgentLink), except a worker's, which has no chat to open; what it said and its steps are there, not here.
 * The time and the spoken label are written by the shared second (lib/format.ts, tick), so a running row never renders.
 */
export const AgentRow = memo(function AgentRow({ agent }: { agent: ChatAgent }) {
  const active = isActive(agent);
  const label = agent.execution?.label ?? STATUS[agent.status] ?? agent.status;
  const word = label === "Working" ? "Running" : label;
  const tone = agentTone(agent.status, active);
  const finishedAt = agent.execution ? agent.execution.finishedAt : agent.finishedAt;
  const timeless = Boolean(agent.execution && !active && finishedAt === undefined);
  const engine = agent.engine ? ENGINE_LABELS[agent.engine] : undefined;
  const href = agent.conversationId ? `/chat/${agent.conversationId}` : boardLink({ channel: "tasks", thread: `task:${agent.id}` });
  const worker = agent.kind === "worker";
  const name = worker ? `Worker: ${agent.title}, ${word.toLocaleLowerCase()}` : `Open ${engine ? `${engine} ` : ""}agent: ${agent.title}, ${word.toLocaleLowerCase()}`;
  const elapsed = (now: number) => Math.max(0, (finishedAt ?? now) - agent.startedAt);
  const time = timeless ? undefined : tick<HTMLSpanElement>((node, now) => {
    const text = took(elapsed(now));
    if (node.textContent !== text) node.textContent = text;
    const link = node.closest("[data-agent]");
    const spoken = `${name}, ${spokenTook(elapsed(now))}`;
    if (link && link.getAttribute("aria-label") !== spoken) link.setAttribute("aria-label", spoken);
  }, active);
  const content = <>
    <span className="relative grid size-9 shrink-0 place-items-center rounded-full border border-border/60 bg-muted/40">
      <ProviderIcon engine={agent.engine} aria-hidden />
      <span className={cn("absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-background", DOT[tone])} data-agent-dot={tone} aria-hidden />
    </span>
    <span className="min-w-0 flex-1">
      <span className="block truncate text-sm font-medium">{agent.title}</span>
      <span className="block truncate text-xs text-muted-foreground" data-agent-label>{word}</span>
    </span>
    {time && <span className="nums shrink-0 text-xs text-muted-foreground" aria-hidden ref={time} />}
    {!worker && <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-hover/agent:translate-x-0.5 motion-reduce:transition-none" aria-hidden />}
  </>;
  return <div className="min-w-0" data-agent-row>
    {/* A worker has no chat of its own: its row is not a link, its result path is its tooltip, and its report comes into this chat. */}
    {worker ? <div role="group" aria-label={name} title={agent.result} data-agent={agent.id} data-agent-kind="worker" data-agent-status={agent.status} data-agent-active={active}
      className="flex min-h-14 min-w-0 items-center gap-3 rounded-lg px-2 py-2">{content}</div>
    : <AgentLink tab={agentTab(agent)} href={href} aria-label={name} data-agent={agent.id} data-agent-status={agent.status} data-agent-active={active}
      className="group/agent flex min-h-14 min-w-0 touch-manipulation items-center gap-3 rounded-lg px-2 py-2 outline-none transition-colors duration-150 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none">{content}</AgentLink>}
    {/* A plan only while it is being worked through: done, its checklist is in the panel the row opens. */}
    {agent.plan && agent.plan.length > 0 && (active || agent.status === "blocked") && <PlanChecklist steps={agent.plan} active running={active} className="ml-14" />}
  </div>;
});

export function AgentRows({ agents }: { agents: ChatAgent[] }) {
  if (!agents.length) return null;
  return <div className="min-w-0" aria-label="Agents">{agents.map((agent) => <AgentRow key={agent.id} agent={agent} />)}</div>;
}

/** Latest first: the agents working now, then the others by when each last did anything. */
export function byLastActive(agents: ChatAgent[]): ChatAgent[] {
  return [...agents].sort((a, b) => Number(isActive(b)) - Number(isActive(a)) || b.lastActiveAt - a.lastActiveAt || b.startedAt - a.startedAt);
}

export function AgentsSurface({ conversationId }: { conversationId: Id<"conversations"> }) {
  const { dashboardKey } = useSession();
  const listed = useQuery(api.dashboard.getChatAgents, { key: dashboardKey, id: conversationId });
  const agents = useMemo(() => listed && byLastActive(listed), [listed]);
  return <section className="min-h-0 flex-1 overflow-y-auto p-4" data-surface="agents" aria-label="Chat agents">
    {agents === undefined ? <Skeleton className="h-16 w-full" /> : agents.length ? <AgentRows agents={agents} />
      : <div className="py-10 text-center text-sm text-muted-foreground"><BotIcon className="mx-auto mb-3 size-6" aria-hidden /><p>No agents yet</p><p className="mt-1 text-xs">Agents Perry starts in this chat appear here.</p></div>}
  </section>;
}
