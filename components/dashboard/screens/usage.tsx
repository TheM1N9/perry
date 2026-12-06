"use client";

import Link from "next/link";
import { RefreshCwIcon } from "lucide-react";
import { toast } from "sonner";
import { useMutation, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { ENGINE_LABELS } from "@/convex/lib/engines";
import { resetsText, standing, usedNow, WARN_PERCENT, type PlanWindow } from "@/convex/lib/usage";
import type { EngineOverview, ShareItem, UsageOverview as UsageView } from "@/convex/usage";
import { ago, fullDate, plural, timeOf, useNow } from "@/lib/format";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ChannelIcon, EmptyState, List, ListSkeleton, Section, type Tone } from "../common";

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
/** "1.2M tokens", "840 tokens". */
export const tokens = (count: number) => `${compact.format(count)} ${count === 1 ? "token" : "tokens"}`;

const KINDS: Record<ShareItem["kind"], string> = { chat: "Chat", contact: "With someone", job: "Schedule", task: "Background task" };

/** Settings → Engines' plans: each engine's limits as it reports them, and Perry's share of them. Unreadable, the engines still show. */
export function usePlans() {
  const { dashboardKey } = useSession();
  return useOptionalQuery(api.usage.overview, { key: dashboardKey });
}

/** Asks the computers to read every plan again, spinning while they do. */
export function RefreshPlans({ overview, now }: { overview: UsageView; now: number }) {
  const { dashboardKey } = useSession();
  const refresh = useMutation(api.usage.requestRefresh);
  // Reading: asked for within the last half minute and no computer has read since; then it stops spinning either way.
  const reading = Boolean(overview.refreshAt && (overview.readAt ?? 0) < overview.refreshAt && Date.now() - overview.refreshAt < 30_000);
  if (overview.computers === 0) return null;
  return (
    <Tooltip>
      <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Refresh usage" aria-busy={reading || undefined} disabled={reading}
        onClick={() => void refresh({ key: dashboardKey }).catch(() => toast.error("Couldn't ask for a refresh."))} />}>
        <RefreshCwIcon className={cn(reading && "animate-spin")} />
      </TooltipTrigger>
      <TooltipContent>{reading ? "Reading your plans…" : overview.readAt ? `Refresh usage · read ${ago(overview.readAt, now)}` : "Refresh usage"}</TooltipContent>
    </Tooltip>
  );
}

/** Only a plan running out says so; one with room left needs no word. */
export function planState(engine: EngineOverview, now: number): { tone: Tone; label: string } | null {
  const { level } = standing(engine.usage, now);
  return level === "out" ? { tone: "danger", label: "Used up" } : level === "low" ? { tone: "warning", label: "Running low" } : null;
}

/**
 * One engine's plan, under its row in Settings → Engines: each of its windows, how full, when it resets, and
 * Perry's part of it. All of the owner's use counts, not only Perry's. The last reading stays while its computer is
 * offline or the engine is signed out; with nothing to tell, there is nothing here. The reading's plan is named when
 * it isn't `accountPlan`, the one the row says: another computer's account, or one since signed out. What went wrong on
 * a computer other than the row's, `runnerId`, says which.
 */
export function PlanUsage({ engine, runnerId, accountPlan, now }: { engine: EngineOverview; runnerId: Id<"runners">; accountPlan?: string; now: number }) {
  const limits = engine.usage?.limits;
  const unread = engine.usage?.unread;
  const { hit } = standing(engine.usage, now);
  const elsewhere = (part: "hit" | "unread") => engine.from[part]?.id !== runnerId ? engine.from[part]?.name : undefined;
  const unreadOn = elsewhere("unread");
  const hitOn = elsewhere("hit");
  const week = engine.share.week;
  const plan = limits?.plan && limits.plan.toLowerCase() !== accountPlan?.toLowerCase() ? limits.plan : undefined;
  const windows = engine.reportsLimits ? limits?.windows ?? [] : [];
  const reading = engine.reportsLimits && engine.signedIn;
  if (!windows.length && !reading && !hit && !week.turns) return null;
  return (
    <div className="mt-3 grid gap-2.5" data-plan={engine.kind}>
      {windows.map((window) => <WindowRow key={window.id} window={window} share={engine.share.windows[window.id]} now={now} />)}
      {reading && !windows.length && !unread && <p className="text-xs text-muted-foreground">Waiting for {engine.label} to report its limits…</p>}
      {reading && unread && (
        <p className="text-xs text-pretty text-muted-foreground">Couldn&apos;t read its limits{unreadOn && ` on ${unreadOn}`}: “{unread.message.slice(0, 300)}” If it keeps happening, sign in again{unreadOn && " there"}.</p>
      )}
      {hit && (
        <p className="text-sm text-pretty text-destructive" role="alert">
          {engine.label}{hitOn && ` on ${hitOn}`} refused a reply for your plan&apos;s limit at {new Date(hit.at).toDateString() === new Date(now).toDateString() ? timeOf(hit.at) : fullDate(hit.at)}: “{hit.message.slice(0, 300)}”
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        {week.turns > 0
          ? `Perry this week: ${engine.tokens === "none" ? plural(week.turns, "reply", "replies") : `${tokens(week.tokens)} over ${plural(week.turns, "reply", "replies")}`}`
          : "Perry this week: nothing yet"}
        {limits && ` · ${plan ? `${plan[0].toUpperCase()}${plan.slice(1)} plan, ` : ""}read ${ago(limits.at, now)}`}
      </p>
    </div>
  );
}

/** One limit window: how full, how much is left and when it resets. */
function WindowRow({ window, share, now }: { window: PlanWindow; share?: { tokens: number; turns: number }; now: number }) {
  const used = usedNow(window, now);
  const resets = resetsText(window, now);
  const bar = used >= 100 ? "[&_[data-slot=progress-indicator]]:bg-destructive" : used >= WARN_PERCENT ? "[&_[data-slot=progress-indicator]]:bg-warning" : "";
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs">
        <span className="font-medium">{window.label}</span>
        <span className={cn("nums", used >= 100 ? "font-medium text-destructive" : used >= WARN_PERCENT ? "font-medium text-warning" : "text-muted-foreground")}>
          {Math.round(used)}% used · {Math.max(0, 100 - Math.round(used))}% left{resets ? ` · ${resets}` : window.resetsAt ? " · reset since" : ""}
        </span>
      </div>
      <Progress value={used} aria-label={`${window.label}: ${Math.round(used)}% used`} className={cn("mt-1", bar)} />
      {/* Nothing yet is said once, for the week, under the windows. */}
      {share && share.turns > 0 && (
        <p className="mt-1 text-xs text-muted-foreground">Perry in this window: {tokens(share.tokens)} over {plural(share.turns, "reply", "replies")}</p>
      )}
    </div>
  );
}

/** Perry's own use: each engine's total this week, then what used the most. */
function Share({ engines, items, now }: { engines: EngineOverview[]; items: ShareItem[]; now: number }) {
  const used = engines.filter((engine) => engine.share.week.turns > 0);
  if (!used.length) {
    return <EmptyState title="Nothing yet this week" />;
  }
  return (
    <>
      <div className="mb-4 flex flex-wrap gap-x-10 gap-y-3">
        {used.map((engine) => (
          <div key={engine.kind}>
            <p className="text-xs text-muted-foreground">{engine.label}</p>
            <p className="mt-0.5 text-lg font-semibold nums">{engine.tokens === "none" ? "—" : compact.format(engine.share.week.tokens)}</p>
            <p className="text-xs text-muted-foreground">{engine.tokens === "none" ? `${plural(engine.share.week.turns, "reply", "replies")}; it reports no tokens` : `tokens over ${plural(engine.share.week.turns, "reply", "replies")}`}</p>
          </div>
        ))}
      </div>
      <List label="What used the most">
        {items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
            {item.channel !== "deleted" && <ChannelIcon channel={item.channel} className="size-4 shrink-0 text-muted-foreground" />}
            <div className="min-w-0 flex-1">
              {item.channel === "deleted"
                ? <p className="truncate text-sm font-medium text-muted-foreground">{item.title}</p>
                : <Link href={`/chat/${item.id}`} className="block truncate text-sm font-medium hover:underline">{item.title}</Link>}
              <p className="text-xs text-muted-foreground">
                {KINDS[item.kind]} · {item.engines.map((kind) => ENGINE_LABELS[kind]).join(", ")} · last {ago(item.lastAt, now)}
              </p>
            </div>
            <div className="text-right text-sm nums">
              <p className="font-medium">{item.tokens ? tokens(item.tokens) : "No token count"}</p>
              <p className="text-xs text-muted-foreground">{plural(item.turns, "reply", "replies")}</p>
            </div>
          </li>
        ))}
      </List>
    </>
  );
}

/** Settings → Engines, last: what Perry's chats, schedules and background tasks used in the last 7 days. */
export function PerryShare() {
  const { value: overview, unavailable } = usePlans();
  const now = useNow(30_000);
  return (
    <Section title="Perry's share this week" tip="What Perry's chats, schedules and background tasks used in the last 7 days, as each engine reported it.">
      {overview ? <Share engines={overview.engines} items={overview.items} now={now} />
        : unavailable ? <EmptyState title="Couldn't read usage" /> : <ListSkeleton rows={3} />}
    </Section>
  );
}
