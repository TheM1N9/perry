"use client";

import Link from "next/link";
import { CircleXIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { useMutation, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { ENGINE_LABELS, type EngineKind } from "@/convex/lib/engines";
import { evenLeft, FRESH_MS, standing, usedNow, WARN_PERCENT, type EngineUsage, type PlanWindow } from "@/convex/lib/usage";
import type { EngineOverview, ShareItem, UsageOverview as UsageView } from "@/convex/usage";
import { ago, plural, timeOf, useNow } from "@/lib/format";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { EmptyState, InfoTip, ListSkeleton, Section, TextTip } from "../common";

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
/** "1.2M tokens", "840 tokens". */
const tokens = (count: number) => `${compact.format(count)} ${count === 1 ? "token" : "tokens"}`;
/** "730K tokens, 21 replies", or only the replies of an engine that counts no tokens. */
export const usedText = ({ tokens: count, turns }: { tokens: number; turns: number }) => [count > 0 && tokens(count), plural(turns, "reply", "replies")].filter(Boolean).join(", ");

const KINDS: Record<ShareItem["kind"], string> = { chat: "Chat", contact: "With someone", job: "Schedule", task: "Background task" };

/** Settings → Engines' plans: what each computer read of them, and what Perry used. Unreadable, the engines still show. */
export function usePlans() {
  const { dashboardKey } = useSession();
  return useOptionalQuery(api.usage.overview, { key: dashboardKey });
}

const DAY_MS = 24 * 60 * 60_000;
/** The time alone today, "Wed 09:00" within the week, and "Dec 27" beyond it, where a weekday would read as this week's. */
const resetTime = (at: number, now: number) => new Date(at).toDateString() === new Date(now).toDateString() ? timeOf(at)
  : new Date(at).toLocaleString(undefined, Math.abs(at - now) < 6 * DAY_MS ? { weekday: "short", hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric" });

/** How long ago, for the middle of a sentence. */
const agoInWords = (at: number, now: number) => ago(at, now).replace(/^now$/, "just now");

/** When this computer last read its plans, and on the first one, having every computer read them again. */
export function PlansRead({ overview, runnerId, signedIn, refresh, now }: { overview: UsageView; runnerId: Id<"runners">; signedIn: EngineKind[]; refresh: boolean; now: number }) {
  const { dashboardKey } = useSession();
  const request = useMutation(api.usage.requestRefresh);
  // The newest reading that came through: `overview.readAt` counts the failed ones too.
  const readAt = Math.max(0, ...overview.engines.map((engine) => signedIn.includes(engine.kind) && engine.readings[runnerId]?.limits?.at || 0));
  const { refreshAt } = overview;
  // Reading: asked for within the last half minute and no computer has read since; then it stops spinning either way.
  const reading = Boolean(refreshAt && Math.max(0, ...Object.values(overview.readAt)) < refreshAt && Date.now() - refreshAt < 30_000);
  return (
    <span className="flex items-center gap-1 text-xs text-muted-foreground">
      {readAt > 0 && <span>Read {agoInWords(readAt, now)}</span>}
      {refresh && (
        <Tooltip>
          <TooltipTrigger render={<Button variant="ghost" size="icon-sm" className="relative touch-manipulation before:absolute before:-inset-1.5" aria-label="Read usage again" aria-busy={reading || undefined} aria-disabled={reading || undefined}
            onClick={() => !reading && void request({ key: dashboardKey }).catch(() => toast.error("Couldn't read usage again."))} />}>
            <RefreshCwIcon className={cn(reading && "animate-spin")} />
          </TooltipTrigger>
          <TooltipContent>{reading ? "Reading your plans…" : "Read usage again"}</TooltipContent>
        </Tooltip>
      )}
    </span>
  );
}

/** A few words with the icon of their kind, so colour is never the only sign. */
export function Note({ tone, children }: { tone: "warning" | "danger"; children: ReactNode }) {
  const Icon = tone === "danger" ? CircleXIcon : TriangleAlertIcon;
  return <span className={cn("inline-flex items-center gap-1 text-xs", tone === "danger" ? "text-destructive" : "text-warning")}><Icon aria-hidden className="size-3.5 shrink-0" />{children}</span>;
}

/** What to say beside an engine's account about its limits, when there is something: the read failed, it refused a reply, or it reports none. */
export function planNote(engine: EngineOverview, usage: EngineUsage | undefined, online: boolean, now: number): ReactNode {
  const { hit } = standing(usage, now);
  if (hit) return <Note tone="danger">Hit its limit {new Date(hit.at).toDateString() === new Date(now).toDateString() ? "at " : ""}{resetTime(hit.at, now)}<InfoTip>{`“${hit.message.slice(0, 300)}”`}</InfoTip></Note>;
  if (usage?.unread) return <Note tone="warning">Couldn&apos;t read its limits{usage.limits && `, last read ${agoInWords(usage.limits.at, now)}`}<InfoTip>{`“${usage.unread.message.slice(0, 300)}”${engine.kind === "claude" ? "" : " If it keeps happening, sign out and in again."}`}</InfoTip></Note>;
  if (!engine.reportsLimits) return "Doesn't report its limits";
  // A computer that is off reads nothing until it is back.
  if (!usage?.limits) return online ? "Reading its limits…" : null;
  if (!usage.limits.windows.length) return "No plan limits";
  return now - usage.limits.at > FRESH_MS ? `Read ${ago(usage.limits.at, now)}` : null;
}

/** An engine's plan on one computer, as that computer last read it: what is left of each limit. All of the owner's use counts, not only Perry's. */
export function PlanLeft({ engine, usage, now }: { engine: EngineOverview; usage?: EngineUsage; now: number }) {
  const limits = usage?.limits;
  if (!engine.reportsLimits || !limits?.windows.length) return null;
  const old = now - limits.at > FRESH_MS;
  return (
    <ul aria-label={`${ENGINE_LABELS[engine.kind]} limits`} className="mt-3 grid gap-x-8 gap-y-3 sm:grid-cols-[repeat(auto-fit,minmax(14rem,1fr))]" data-plan={engine.kind}>
      {limits.windows.map((window) => <li key={window.id} className="min-w-0" data-window={window.id}><WindowLeft window={window} old={old} now={now} /></li>)}
    </ul>
  );
}

/** One limit, as a meter: its name and what is left (or when it is back), over a thin bar with what an even pace would have left. */
function WindowLeft({ window, old, now }: { window: PlanWindow; old: boolean; now: number }) {
  const name = <span className="text-xs font-medium text-muted-foreground">{window.label}</span>;
  if (window.resetsAt && window.resetsAt <= now) return <div className="flex items-baseline justify-between gap-x-3">{name}<span className="text-sm text-muted-foreground">Has reset since</span></div>;
  const used = usedNow(window, now);
  const out = used >= 100;
  // The last of it still shows as 1%: only what is gone reads as none.
  const left = out ? 0 : Math.max(1, Math.round(100 - used));
  const low = !out && used >= WARN_PERCENT;
  const even = old ? undefined : evenLeft(window, now);
  const pace = even === undefined ? `${left}% left` : `${left}% left. An even pace would leave ${Math.round(even)}%.`;
  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        {name}
        <span className="flex flex-wrap items-baseline justify-end gap-x-1.5 text-sm nums">
          {out ? <span className="inline-flex items-center gap-1 font-medium text-destructive"><CircleXIcon aria-hidden className="size-3.5 self-center" />Used up</span>
            : <span className={cn("font-medium", low && "text-warning")}>{left}% left</span>}
          {window.resetsAt && <span className="text-muted-foreground">· {out ? "back" : "resets"} {resetTime(window.resetsAt, now)}</span>}
        </span>
      </div>
      {low && <div className="mt-0.5 text-right"><Note tone="warning">Running low</Note></div>}
      <TextTip tip={pace} className="block py-1.5">
        <span className="sr-only">{pace}</span>
        <span aria-hidden className={cn("relative block h-1.5 rounded-full", old ? "bg-muted" : out ? "bg-destructive/25" : low ? "bg-warning/25" : "bg-primary/20")}>
          <span className={cn("absolute inset-y-0 left-0 rounded-full", old ? "bg-muted-foreground" : low ? "bg-warning" : "bg-primary")} style={{ width: `${left}%` }} />
          {even !== undefined && <span className="absolute -inset-y-0.5 w-0.5 -translate-x-1/2 rounded-full bg-foreground ring-2 ring-background" style={{ left: `${even}%` }} data-even={Math.round(even)} />}
        </span>
      </TextTip>
    </>
  );
}

/** What the mark on the bars is. */
export const EvenPaceKey = () => <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><span aria-hidden className="h-3.5 w-[3px] rounded-full bg-foreground" />Even pace</span>;

/** Settings → Engines, last: which chats, schedules and background tasks used the most in the last 7 days. */
export function PerryUsed() {
  const { value: overview, unavailable } = usePlans();
  const now = useNow(30_000);
  const most = Math.max(1, ...(overview?.items ?? []).map((item) => item.tokens));
  return (
    <Section title="What Perry used this week" className="mt-10 border-t-0 pt-0" actions={overview?.week.tokens ? <span className="text-xs text-muted-foreground nums">{tokens(overview.week.tokens)}</span> : undefined}>
      {!overview ? unavailable ? <EmptyState title="Couldn't read usage" /> : <ListSkeleton rows={3} />
        : !overview.items.length ? <p className="text-sm text-muted-foreground">Nothing yet</p>
        : (
          <ul aria-label="What used the most" className="grid gap-3">
            {overview.items.map((item) => (
              <li key={item.id} className="grid items-center gap-x-4 gap-y-1 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
                <div className="min-w-0">
                  {item.channel === "deleted" ? <p className="truncate text-sm font-medium text-muted-foreground">{item.title}</p>
                    : <Link href={`/chat/${item.id}`} className="block truncate text-sm font-medium hover:underline">{item.title}</Link>}
                  <p className="truncate text-xs text-muted-foreground">{KINDS[item.kind]}, {item.engines.map((kind) => ENGINE_LABELS[kind]).join(", ")}</p>
                </div>
                <TextTip tip={`${usedText(item)}. Last used ${agoInWords(item.lastAt, now)}.`} className="flex items-center gap-2 text-sm nums">
                  {item.tokens > 0
                    ? <><span aria-hidden className="h-3 min-w-0.5 rounded-r-sm bg-primary" style={{ width: `calc((100% - 4rem) * ${item.tokens / most})` }} />{compact.format(item.tokens)}<span className="sr-only"> tokens</span></>
                    : <span className="text-xs text-muted-foreground">{plural(item.turns, "reply", "replies")}</span>}
                </TextTip>
              </li>
            ))}
          </ul>
        )}
    </Section>
  );
}
