"use client";

import Link from "next/link";
import { createContext, useContext, useId, useMemo, type ComponentProps } from "react";
import { BotIcon, ChevronRightIcon } from "lucide-react";
import { useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ChatAgent, ChatSummary } from "@/convex/dashboard";
import { tickText } from "@/lib/format";
import { boardLink } from "@/lib/board-links";
import { useSession } from "@/lib/session";
import { Skeleton } from "@/components/ui/skeleton";
import { ENGINE_LABELS } from "@/convex/lib/engines";
import { ProviderIcon } from "../provider-icon";
import { took, type Turn } from "./work";
import { PlanChecklist } from "./plan";
import { markdownPlainText } from "./timeline-minimap.logic";
import { StatusMark, type Tone } from "../status-indicator";
import { loadAgentSurface } from "./panel/lazy-agent";
import type { AgentTab } from "./panel/store";

/** Opens an agent in the panel beside the chat it is in (chat-screen.tsx); none where there is no such panel. `from`: the link clicked, which gets focus back. */
export const OpenAgent = createContext<((tab: AgentTab, from: HTMLElement) => void) | null>(null);

const agentTab = (agent: ChatAgent): AgentTab => ({ id: agent.execution ? `task:${agent.id}` : `agent:${agent.id}`, title: agent.title, engine: agent.engine });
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

const STATUS = { queued: "Queued", running: "Working", blocked: "Needs you", done: "Completed", failed: "Failed", cancelled: "Stopped" };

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
function agentTone(status: ChatAgent["status"], active: boolean): Tone {
  return active ? "working" : status === "blocked" ? "needs-you" : status === "failed" ? "failed" : status === "done" ? "done" : status === "cancelled" ? "stopped"
    : "working";
}

/** What an agent last said, for its row's one line: plain words, its code blocks and tables left out. The line holds little, so only the start is read. */
const lastWords = (markdown: string) => markdownPlainText(markdown.slice(0, 2000).replace(/\r\n?/g, "\n")
  .replace(/^[ \t]*(`{3,}|~{3,})[\s\S]*?(?:^[ \t]*\1.*$|$(?![\s\S]))/gm, "")
  // A row with a bar, the dashes under it, and the rows that follow.
  .replace(/^[^\n|]*\|.*\n[ \t]*[|:-][ \t|:-]*$(?:\n[^\n|]*\|.*)*/gm, ""));

export function AgentRow({ agent }: { agent: ChatAgent }) {
  const description = useId();
  const active = isActive(agent);
  const label = agent.execution?.label ?? STATUS[agent.status];
  const said = useMemo(() => agent.text && lastWords(agent.text), [agent.text]);
  const finishedAt = agent.execution ? agent.execution.finishedAt : agent.finishedAt;
  const href = agent.conversationId ? `/chat/${agent.conversationId}` : boardLink({ channel: "tasks", thread: `task:${agent.id}` });
  const content = <>
    <span className="grid size-8 shrink-0 place-items-center rounded-full border border-border/60">
      <ProviderIcon engine={agent.engine} aria-label={agent.engine ? ENGINE_LABELS[agent.engine] : "Agent"} role="img" />
    </span>
    {/* Its state as an icon and a word, as the sidebar labels chats, then what it last said. */}
    <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{agent.title}</span>
      <span id={description} className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <StatusMark tone={agentTone(agent.status, active)} data-agent-label>{label}</StatusMark>
        {said && <span className="min-w-0 truncate">{said}</span>}
      </span></span>
    <span className="nums w-14 shrink-0 text-right text-xs text-muted-foreground" aria-hidden
      ref={tickText((now) => agent.execution && !active && finishedAt === undefined ? "—" : took(Math.max(0, (finishedAt ?? now) - agent.startedAt)), active)} />
    <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
  </>;
  const className = "flex min-h-16 min-w-0 touch-manipulation items-center gap-3 rounded-lg px-2 py-2 outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring";
  const row = <AgentLink tab={agentTab(agent)} href={href} className={className} data-agent={agent.id} data-agent-status={agent.status} data-agent-active={active}
    aria-label={`Open ${agent.engine ? `${ENGINE_LABELS[agent.engine]} ` : ""}agent: ${agent.title}. ${label}`} aria-describedby={description}>{content}</AgentLink>;
  return <div>{row}{agent.plan && agent.plan.length > 0 && <PlanChecklist steps={agent.plan} active={active || agent.status === "blocked"} running={active} className="ml-11" />}</div>;
}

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
