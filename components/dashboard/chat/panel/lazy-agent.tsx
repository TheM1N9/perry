"use client";

import { lazy, Suspense, useState, type ComponentProps, type LazyExoticComponent } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { ProviderIcon } from "../../provider-icon";
import type { AgentSurface as Surface } from "./agent";
import type { AgentTab } from "./store";

export const loadAgentSurface = () => import("./agent");

/** The frame at the bottom of an agent's tab: its engine and model, its state and time. */
export const AGENT_CARD = "flex min-h-12 items-center gap-2.5 rounded-2xl border border-border/50 bg-muted/30 py-1.5 pr-1.5 pl-4 text-sm";

/** An agent's tab before it is read: laid out as it will be, so nothing jumps when it comes. */
export function AgentLoading({ engine }: { engine?: AgentTab["engine"] }) {
  return <div className="flex min-h-0 flex-1 flex-col" data-surface="agent" aria-busy="true">
    <div className="min-h-0 flex-1 space-y-4 overflow-hidden px-4 py-5" role="status" aria-label="Loading the agent">
      <Skeleton className="ml-auto h-11 w-3/5 rounded-3xl" /><Skeleton className="h-4 w-2/5" /><Skeleton className="h-4 w-4/5" /><Skeleton className="h-4 w-3/5" />
    </div>
    <div className="shrink-0 px-3 pb-3"><div className={AGENT_CARD}><ProviderIcon engine={engine} aria-hidden /><Skeleton className="h-4 w-40" /></div></div>
  </div>;
}

// A lazy component keeps the error of a fetch that failed, so the next mount (the panel's Retry) gets a new one.
const surface = (): LazyExoticComponent<typeof Surface> => lazy(() => loadAgentSurface().then((module) => ({ default: module.AgentSurface }), (error: unknown) => { latest = surface(); throw error; }));
let latest = surface();

/** An agent's tab (agent.tsx) in its own chunk, with the task forms it brings: fetched as its link is pointed at, or as it opens. */
export function AgentSurface(props: ComponentProps<typeof Surface>) {
  const [Loaded] = useState(() => latest);
  return <Suspense fallback={<AgentLoading engine={props.known?.engine} />}><Loaded {...props} /></Suspense>;
}
