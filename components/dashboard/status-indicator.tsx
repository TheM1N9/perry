"use client";

import { useEffect, useRef, useState } from "react";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { CircleAlertIcon, CircleCheckIcon, CircleSlashIcon, Clock3Icon, HandIcon } from "lucide-react";
import type { ChatStatus } from "@/convex/dashboard";
import { tickText, timeOf } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** How long a chat that just finished says "Done", when its reply is already seen. */
const DONE_MS = 4_000;

/** True for a few seconds after the chat goes from working to finished. */
function useJustFinished(status: ChatStatus) {
  const previous = useRef(status);
  const [done, setDone] = useState(false);
  useEffect(() => {
    const was = previous.current;
    previous.current = status;
    if (was === "running" && status === "idle") {
      setDone(true);
      const timer = window.setTimeout(() => setDone(false), DONE_MS);
      return () => window.clearTimeout(timer);
    }
    if (status !== "idle") setDone(false);
  }, [status]);
  return done;
}

/** "12s", "4m", "1h 5m": how long it has been working, short enough for a sidebar row. */
export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** The word each state shows, the same everywhere a chat is listed. Idle and read says nothing. */
export function statusWord(status: ChatStatus, unseen?: boolean): string | null {
  return status === "running" ? "Working" : status === "needs-approval" ? "Needs you"
    : status === "error" ? "Failed" : unseen ? "Done" : null;
}

/** What a chat's label means in full, for its tooltip and screen readers. */
export function statusLabel(status: ChatStatus, unseen?: boolean): string | null {
  return status === "running" ? "Working" : status === "needs-approval" ? "Needs your approval or answer"
    : status === "error" ? "The last reply failed" : unseen ? "Reply ready, not opened yet" : null;
}

/** The tip on a label, data-solid for the pet's window, which lists chats too. */
function Tip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent data-solid>{label}</TooltipContent>
    </Tooltip>
  );
}

/** The working spinner, a ring that turns, or pulses where motion is reduced. */
function Ring() {
  return <span className="size-3 shrink-0 rounded-full border-[1.5px] border-current/25 border-t-current motion-safe:animate-status-spin motion-reduce:animate-status-pulse" aria-hidden />;
}

/** The kinds of state a label shows, each with its icon and colour, the same for chats, projects and agents. */
export type Tone = "working" | "needs-you" | "failed" | "done" | "stopped";

const TONES: Record<Tone, string> = {
  working: "text-sky-700 dark:text-sky-300", "needs-you": "text-warning", failed: "text-destructive", done: "text-success", stopped: "text-muted-foreground",
};

/** An icon and a few words in a state's colour; the words are the children. */
export function StatusMark({ tone, className, children, ...rest }: { tone: Tone; className?: string; children: ReactNode } & Omit<ComponentProps<"span">, "children">) {
  return (
    <span {...rest} className={cn("inline-flex shrink-0 items-center gap-1 text-xs leading-none font-medium whitespace-nowrap tabular-nums [&_svg]:size-3.5! [&_svg]:shrink-0", TONES[tone], className)}>
      {tone === "working" ? <Ring /> : tone === "needs-you" ? <HandIcon aria-hidden /> : tone === "failed" ? <CircleAlertIcon aria-hidden />
        : tone === "stopped" ? <CircleSlashIcon aria-hidden /> : <CircleCheckIcon aria-hidden />}
      {children}
    </span>
  );
}

/**
 * What a chat is doing, as an icon and a short word that read at a glance:
 * a spinner and how long it has been working, an amber "Needs you" while it
 * waits on you, a red "Failed" when the last reply failed, and a green
 * "Done" once a reply is ready, until you open it (or for a moment when you
 * were already watching it land). A read, idle chat shows nothing, or
 * `fallback`. The time ticks from one shared clock (tickText), so nothing
 * around it renders each second.
 */
export function StatusIndicator({ status, unseen, since, queued = false, className, fallback = null, tip = true }: {
  status: ChatStatus; unseen?: boolean; since?: number; className?: string; fallback?: ReactElement | null;
  /** Running, but held in Perry's queue for a free slot: no time ticks until it starts. */
  queued?: boolean;
  /** False where the row around it already has a tooltip saying the same. */
  tip?: boolean;
}) {
  const done = useJustFinished(status);
  if (status === "running" && queued) {
    const waiting = <span role="img" aria-label="Waiting for a free slot" data-status="queued"
      className={cn("inline-flex shrink-0 items-center gap-1 text-xs leading-none font-medium whitespace-nowrap text-muted-foreground [&_svg]:size-3.5! [&_svg]:shrink-0", className)}>
      <Clock3Icon aria-hidden /><span>Waiting for a free slot</span>
    </span>;
    return tip ? <Tip label="Your computer is running as many replies as it can. This one starts when one finishes.">{waiting}</Tip> : waiting;
  }
  const word = statusWord(status, unseen) ?? (done ? "Done" : null);
  if (!word) return fallback;
  const label = status === "running" && since !== undefined ? `Working since ${timeOf(since)}` : statusLabel(status, unseen) ?? "Done";
  const tone: Tone = status === "running" ? "working" : status === "needs-approval" ? "needs-you" : status === "error" ? "failed" : "done";
  const kind = status === "running" ? "running" : status === "needs-approval" ? "needs-approval" : status === "error" ? "error" : unseen ? "unseen" : "done";
  const shown = (
    <StatusMark tone={tone} role="img" aria-label={label} data-status={kind}
      className={cn(kind === "done" && "animate-in fade-in duration-150 motion-reduce:animate-none", className)}>
      {status === "running" && since !== undefined
        ? <span ref={tickText((now) => elapsed(now - since))} />
        : <span>{word}</span>}
    </StatusMark>
  );
  return tip ? <Tip label={label}>{shown}</Tip> : shown;
}
