"use client";

import Link from "next/link";
import { ArchiveIcon, CheckIcon, ChevronRightIcon, HeartPulseIcon, MessageSquareIcon, PlayIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useMutation } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { BoardAsk, BoardThread, BoardWaiting } from "@/convex/board";
import type { UpdateGroup } from "@/convex/lib/updates";
import { errorText, useNow } from "@/lib/format";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ActionButton, attempt } from "../common";

/*
 * What the Board asks of the owner, and the one-click answers beside it: a question in a sentence with its details
 * folded underneath, Allow / Don't allow, Yes / No, Accept / Ask for changes, Retry / Run again, and Archive with
 * Undo. Also the fold Done sits behind, and the line that says how Perry's own upkeep is doing.
 */

const DAY = 86_400_000;
/** What Retry tells a failed task: carry on, not start over. */
export const RETRY = "Try again. Keep what is already done and pick up where the last attempt stopped.";
/** What Ask again tells a task whose approval expired: check it is still wanted, then ask afresh. */
const ASK_AGAIN = "Recheck the current facts and whether this is still needed. Obtain a fresh execution approval before acting.";

/** "Waiting 4 days" for a question left more than a day; nothing for a fresh one. */
export function waitingFor(at: number, now: number): string | undefined {
  const days = Math.floor((now - at) / DAY);
  return days >= 1 ? `Waiting ${days} ${days === 1 ? "day" : "days"}` : undefined;
}

/** A question in a sentence, then everything the agent wrote, folded. */
export function NeedQuestion({ need, command, className }: { need: BoardAsk; command?: boolean; className?: string }) {
  return <div className={cn("space-y-1.5", className)} data-need>
    <p className="text-sm font-medium text-foreground [overflow-wrap:anywhere]" data-need-question>{need.question}</p>
    {need.details && <details className="text-xs text-muted-foreground" data-need-details>
      <summary className="min-h-8 w-fit cursor-pointer select-none py-1 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring">Show details</summary>
      <p className={cn("mt-1 max-h-72 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]", command && "font-mono")}>{need.details}</p>
    </details>}
  </div>;
}

type Quick = { thread?: BoardThread; waiting?: BoardWaiting; open: string };

/** The one-click answers for a card or a row; nothing when the item asks nothing of the owner. */
export function QuickActions({ thread, waiting, open, className }: Quick & { className?: string }) {
  const { dashboardKey } = useSession();
  const decide = useMutation(api.approvals.decide);
  const answer = useMutation(api.tasks.answerFromDashboard);
  const drop = useMutation(api.taskDecisions.dropFromDashboard);
  const resolve = useMutation(api.tasks.resolveCompletionFromDashboard);
  const runNow = useMutation(api.jobs.runNow);
  const archive = useMutation(api.dashboard.archiveGoal);
  const raw = (id: string) => id.slice(id.indexOf(":") + 1);
  const buttons: ReactNode[] = [];
  const reply = <Button key="reply" size="sm" variant="outline" render={<Link href={open} scroll={false} />} data-quick="reply"><MessageSquareIcon />Reply</Button>;

  if (waiting?.kind === "approval") {
    const id = raw(waiting.id) as Id<"approvals">;
    const say = (approved: boolean) => async () => {
      if (!await decide({ key: dashboardKey, id, approved })) throw new Error("That request was already answered, or it expired.");
    };
    buttons.push(
      <ActionButton key="allow" size="sm" action={say(true)} success="Allowed. It's going ahead." data-quick="allow"><CheckIcon />Allow</ActionButton>,
      <ActionButton key="deny" size="sm" variant="outline" action={say(false)} success="Declined. It won't run." data-quick="deny"><XIcon />Don't allow</ActionButton>,
    );
  } else if (waiting?.kind === "question" && waiting.also?.length) {
    const [own, ...copies] = waiting.also;
    // The copies of the same question go with it: answered here, they are dropped rather than asked again.
    const settleCopies = () => Promise.all(copies.map((copy) => copy.version ? drop({ key: dashboardKey, id: copy.id, version: copy.version }) : null));
    const say = (text: string) => async () => { await answer({ key: dashboardKey, id: own.id, answer: text, decisionVersion: own.version }); await settleCopies(); };
    if (waiting.need.expired) {
      const dropAll = () => Promise.all(waiting.also!.map((copy) => copy.version ? drop({ key: dashboardKey, id: copy.id, version: copy.version }) : null));
      buttons.push(
        <ActionButton key="again" size="sm" action={say(ASK_AGAIN)} success="Perry will ask again before doing anything." data-quick="again"><RotateCcwIcon />Ask again</ActionButton>,
        <ActionButton key="drop" size="sm" variant="outline" action={dropAll} success="Dropped. Perry won't ask about it again." data-quick="drop"><XIcon />Drop</ActionButton>,
      );
    } else if (waiting.need.yesNo) {
      buttons.push(
        <ActionButton key="yes" size="sm" action={say("Yes.")} success="Answered yes. It carries on." data-quick="yes"><CheckIcon />Yes</ActionButton>,
        <ActionButton key="no" size="sm" variant="outline" action={say("No.")} success="Answered no." data-quick="no"><XIcon />No</ActionButton>,
      );
    }
    if (!waiting.need.expired) buttons.push(reply);
  } else if (waiting) {
    buttons.push(<Button key="answer" size="sm" variant="outline" render={<Link href={waiting.href} scroll={false} />} data-quick="reply"><MessageSquareIcon />Answer</Button>);
  } else if (thread?.status === "review" && thread.reviewVersion) {
    const version = thread.reviewVersion;
    buttons.push(
      <ActionButton key="accept" size="sm" action={() => resolve({ key: dashboardKey, id: raw(thread.id) as Id<"tasks">, version, action: "complete" })} success="Accepted. The task is done." data-quick="accept"><CheckIcon />Accept</ActionButton>,
      <Button key="changes" size="sm" variant="outline" render={<Link href={open} scroll={false} />} data-quick="changes">Ask for changes</Button>,
    );
  } else if (thread?.fix) {
    const fix = thread.fix;
    if (fix.action === "retry") buttons.push(<ActionButton key="retry" size="sm" variant="outline" action={() => answer({ key: dashboardKey, id: raw(thread.id) as Id<"tasks">, answer: RETRY })} success="Trying again from where it stopped." data-quick="retry"><RotateCcwIcon />Retry</ActionButton>);
    if (fix.action === "run") buttons.push(<ActionButton key="run" size="sm" variant="outline" action={() => runNow({ key: dashboardKey, id: raw(thread.id) as Id<"jobs"> })} success={`Running “${thread.title}” again.`} data-quick="run"><PlayIcon />Run again</ActionButton>);
    const chat = thread.chatId ?? thread.sourceChatId;
    if (fix.action === "chat" && chat) buttons.push(<Button key="chat" size="sm" variant="outline" render={<Link href={`/chat/${chat}`} />} data-quick="chat"><MessageSquareIcon />Open chat</Button>);
    if (fix.action === "open" || fix.action === "chat" && !chat) buttons.push(<Button key="open" size="sm" variant="outline" render={<Link href={open} scroll={false} />} data-quick="open">See what happened</Button>);
  } else if (thread?.kind === "goal" && thread.progress?.idleDays !== undefined) {
    const id = raw(thread.id) as Id<"goals">;
    buttons.push(<Button key="archive" size="sm" variant="outline" data-quick="archive" onClick={() => void attempt(async () => {
      await archive({ key: dashboardKey, id, archived: true });
      toast.success(`Archived “${thread.title}”.`, {
        action: { label: "Undo", onClick: () => void archive({ key: dashboardKey, id, archived: false }).catch((cause: unknown) => toast.error(`Couldn't bring it back: ${errorText(cause)}`)) },
      });
    })}><ArchiveIcon />Archive</Button>);
  }
  if (!buttons.length) return null;
  return <div className={cn("flex flex-wrap items-center gap-1.5", className)} data-quick-actions>{buttons}</div>;
}

/** A goal's milestones as a bar, and a nudge with the next step when it has not moved for days. */
export function GoalProgress({ progress, className }: { progress: NonNullable<BoardThread["progress"]>; className?: string }) {
  if (!progress.total) return null;
  return <div className={cn("space-y-1.5", className)} data-goal-progress>
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done} aria-label="Milestones reached">
        <span className="block h-full rounded-full bg-foreground/70" style={{ width: `${(progress.done / progress.total) * 100}%` }} />
      </span>
      <span className="tabular-nums">{progress.done} of {progress.total}</span>
    </div>
    {progress.idleDays !== undefined && <p className="text-xs text-muted-foreground" data-goal-nudge>
      No progress in <span className="tabular-nums">{progress.idleDays}</span> days.{progress.next ? <> Next: <span className="text-foreground">{progress.next}</span></> : null}
    </p>}
  </div>;
}

/** The line about Perry's own upkeep: quiet when all is well, a link to what needs a look when not. */
export function HealthLine({ threads, health, href }: { threads: BoardThread[]; health: UpdateGroup[]; href: string }) {
  if (!threads.length && !health.length) return null;
  // Each job once, however many of its runs failed; then the server's own scheduler, once per kind of problem.
  const problems = new Set([...threads.filter((thread) => thread.status === "failed").map((thread) => thread.title.toLowerCase()), ...health.map((group) => group.title.toLowerCase())]).size;
  return <Link href={href} scroll={false} data-health={problems}
    className={cn("inline-flex min-h-10 items-center gap-1.5 rounded-md px-2 text-xs outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring", problems ? "text-warning" : "text-muted-foreground")}>
    <HeartPulseIcon aria-hidden className="size-3.5" />
    {problems ? <>Perry's upkeep: <span className="tabular-nums">{problems}</span> {problems === 1 ? "needs" : "need"} a look</> : "Perry's upkeep is running fine"}
    <ChevronRightIcon aria-hidden className="size-3.5" />
  </Link>;
}

const FOLD = "perry.board.done-open";
/** Done stays folded until opened, and remembers it in this browser; a blocked storage keeps it for the visit. */
export function useDoneFold(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    try { setOpen(window.localStorage.getItem(FOLD) === "1"); } catch { /* storage blocked: folded, as the default */ }
  }, []);
  return [open, (next: boolean) => {
    setOpen(next);
    try { window.localStorage.setItem(FOLD, next ? "1" : "0"); } catch { /* storage blocked: kept for this visit */ }
  }];
}
/** Done in the last few days shows when Done is opened; the rest is behind Show older. */
export const RECENT_DONE_MS = 3 * DAY;

/** Done's own heading: what it holds, and the switch that opens it. */
export function DoneToggle({ count, open, onToggle, className, children }: { count: number; open: boolean; onToggle: () => void; className?: string; children?: ReactNode }) {
  return <button type="button" aria-expanded={open} onClick={onToggle} data-done-toggle
    className={cn("flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-sm outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring", className)}>
    <ChevronRightIcon aria-hidden className={cn("size-4 shrink-0 transition-transform motion-reduce:transition-none", open && "rotate-90")} />
    {children ?? <span className="flex-1 font-semibold">Done</span>}
    <span className="rounded-md px-2 py-0.5 text-xs tabular-nums text-muted-foreground" data-done-count>{count}</span>
  </button>;
}

/** "Waiting 4 days", ticking over at most every minute, for a card or a row left waiting. */
export function WaitingAge({ at }: { at: number }) {
  const now = useNow(60_000);
  const age = waitingFor(at, now);
  return age ? <span className="font-medium text-warning tabular-nums" data-waiting-age>{age}</span> : null;
}
