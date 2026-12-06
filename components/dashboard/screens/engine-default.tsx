"use client";

import Link from "next/link";
import { toast } from "sonner";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { EngineView } from "@/convex/engines";
import { ENGINE_LABELS, RUNNABLE_ENGINES, type EngineKind } from "@/convex/lib/engines";
import { standing, usedNow, type EngineUsage } from "@/convex/lib/usage";
import type { EngineOverview } from "@/convex/usage";
import { errorText, useNow } from "@/lib/format";
import { useSession } from "@/lib/session";
import { settingsHref } from "@/lib/settings";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SettingRow, SettingRows, StatusBadge } from "../common";
import { distance } from "../default-engine";
import { ProviderIcon } from "../provider-icon";
import { usePlans } from "./usage";

type Computer = { id: string; name: string; online: boolean; engines: EngineView[] };

/** Installed and signed in on that computer, and not too old for Perry: it can be the default, though its computer may be off now. */
export const isConnected = (engine: EngineView) => engine.installed && engine.signedIn && engine.update?.need !== "required";

/** The account an engine is signed in to there. One with no email could be any account, so it stands alone. */
export const accountOf = (computer: { id: string }, engine: EngineView) => engine.auth.email ? `${engine.auth.label ?? ""} ${engine.auth.email}` : computer.id;

/** An engine in the default's dropdown: a connected one, or the default itself, with what keeps it from answering. */
type DefaultOption = {
  kind: EngineKind;
  label: string;
  /** The account, and the computers it is on when that isn't all of them. */
  detail: string;
  /** "58% left", of its fullest limit. */
  left?: string;
  /** Why it can't answer now. */
  trouble?: string;
  /** Where that is put right: its row further down. */
  fix?: { label: string; href: string };
};

/** A reading older than this says nothing sure about what is left: the runner reads every five minutes. */
const FRESH_MS = 30 * 60_000;

function leftOf(usage: EngineUsage, now: number): string | undefined {
  const { limits } = usage;
  const { level, window } = standing(usage, now);
  if (level === "out") return "Used up";
  return limits && window && now - limits.at < FRESH_MS ? `${Math.max(0, 100 - Math.round(usedNow(window, now)))}% left` : undefined;
}

/** Of the computers an engine can't answer on, the one closest to it: what is in the way there, and its row further down. */
function nearest(on: Array<{ computer: Computer; engine: EngineView }>): Pick<DefaultOption, "fix"> & { trouble: string } | undefined {
  // An update comes before an install, and an install before a computer it can't be installed on from here.
  const far = ({ computer, engine }: (typeof on)[number]) => distance(engine, computer.online) + (engine.installed ? 0 : engine.installable ? 0.25 : 0.5);
  const first = [...on].sort((a, b) => far(a) - far(b))[0];
  if (!first) return undefined;
  const { computer, engine } = first;
  const [trouble, way] = !computer.online ? [`${computer.name} offline`]
    : !engine.installed ? ["Not installed", engine.installable && "Install"]
    : engine.update?.need === "required" ? ["Update required", "Update"]
    : ["Signed out", "Sign in"];
  return { trouble, fix: way ? { label: way, href: settingsHref({ section: "engines", find: `${engine.label} on ${computer.name}` }) } : undefined };
}

/** The connected engines, by name, and the default wherever it stands: it is never swapped for another, nor left out. */
function defaultOptions(computers: Computer[], plans: EngineOverview[], current: EngineKind | null, now: number): DefaultOption[] {
  return RUNNABLE_ENGINES.flatMap((kind): DefaultOption[] => {
    const on = computers.flatMap((computer) => computer.engines.filter((engine) => engine.kind === kind).map((engine) => ({ computer, engine })));
    const label = ENGINE_LABELS[kind];
    const connected = on.filter(({ engine }) => isConnected(engine));
    if (connected.length) {
      const online = connected.filter(({ computer }) => computer.online);
      const usable = online.length ? online : connected;
      const names = usable.map(({ computer }) => computer.name).join(", ");
      const accounts = new Set(usable.map(({ computer, engine }) => accountOf(computer, engine)));
      // A reading or a limit hit may be another account's, on a computer that is off now: it says nothing of this one.
      const read = plans.find((item) => item.kind === kind);
      const ours = (part: "limits" | "hit") => connected.some(({ computer, engine }) => computer.id === read?.from[part]?.id && accounts.has(accountOf(computer, engine)));
      const usage: EngineUsage = { limits: ours("limits") ? read?.usage?.limits : undefined, hit: ours("hit") ? read?.usage?.hit : undefined };
      // With no email to tell them apart, two computers on the same plan are one name, not two accounts.
      const signedIn = usable.filter(({ engine: { auth } }) => auth.label || auth.type);
      const held = new Set(signedIn.map(({ engine: { auth } }) => `${auth.label ?? "Signed in"}${auth.plan ? ` ${auth.plan[0].toUpperCase()}${auth.plan.slice(1)}` : ""}`));
      const emails = new Set(signedIn.flatMap(({ engine }) => engine.auth.email ?? []));
      const named = held.size > 1 || emails.size > 1 ? `${Math.max(held.size, emails.size)} accounts` : [...held][0] ?? "Free models";
      return [{
        kind, label,
        detail: usable.length < computers.length ? `${named} · ${names}` : named,
        // What is left is one account's: with two there is no one number.
        left: accounts.size === 1 ? leftOf(usage, now) : undefined,
        trouble: online.length ? undefined : `${names} offline`,
        // It can be made ready on a computer that is on.
        fix: online.length || kind !== current ? undefined : nearest(on.filter(({ computer }) => computer.online))?.fix,
      }];
    }
    if (kind !== current) return [];
    const found = nearest(on);
    return [{ kind, label, detail: "", trouble: found?.trouble ?? "Not on a connected computer", fix: found?.fix }];
  }).sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Settings → Engines' first row: the engine Perry uses unless a chat or job picks another, chosen among the connected
 * ones. New web chats start on it; phone, schedule and task chats without one of their own move to it from their next
 * turn; a web chat already started keeps its own. Unset, Perry asks before any turn. Signed out or gone, it stays the
 * default and says so.
 */
export function DefaultEngine() {
  const { dashboardKey } = useSession();
  const now = useNow(30_000);
  const current = useQuery(api.dashboard.getDefaultEngine, { key: dashboardKey });
  const computers = useQuery(api.engines.list, { key: dashboardKey });
  const { value: plans } = usePlans();
  const setDefault = useMutation(api.dashboard.setDefaultEngine).withOptimisticUpdate((store, args) => {
    store.setQuery(api.dashboard.getDefaultEngine, { key: args.key }, args.engine);
  });
  // Settings waits for both before it shows this (EnginesSection).
  if (current === undefined || computers === undefined) return null;
  const options = defaultOptions(computers, plans?.engines ?? [], current, now);
  const chosen = options.find((option) => option.kind === current);
  // With nothing to choose, an engine signed in but too old for Perry is nearer than one to sign in to.
  const old = options.length ? undefined : computers.flatMap((computer) => computer.engines.map((engine) => ({ computer, engine })))
    .find(({ computer, engine }) => computer.online && engine.installed && engine.signedIn && engine.update?.need === "required");
  const first = old ? { label: `Update ${old.engine.label}`, find: `${old.engine.label} on ${old.computer.name}` } : { label: "Sign in to an engine", find: "Engines" };
  const choose = (engine: EngineKind | null) => {
    if (!engine || engine === current) return;
    void setDefault({ key: dashboardKey, engine })
      .then(() => toast.success(`Perry now uses ${ENGINE_LABELS[engine]} by default.`), (cause) => toast.error(`Couldn't change the default engine. ${errorText(cause)}`));
  };
  return (
    <section aria-label="Default engine" className="scroll-mt-16 rounded-sm outline-offset-8 outline-primary/50 data-found:outline-2">
      <SettingRows>
        <SettingRow label="Default engine" tip="For new chats, phone messages, schedules and tasks. Chats already started keep theirs."
          description={old ? `${old.engine.label} is too old for Perry.` : !options.length ? "No engine is signed in." : !current ? "Choose one to start chatting." : undefined}
          control={options.length ? (
            <>
              {chosen?.trouble && <StatusBadge tone="warning">{chosen.trouble}</StatusBadge>}
              {chosen?.fix && <Button size="sm" variant="outline" nativeButton={false} render={<Link href={chosen.fix.href} />}>{chosen.fix.label}</Button>}
              <Select modal={false} items={options.map(({ kind, label }) => ({ value: kind, label }))} value={current} onValueChange={choose}>
                <SelectTrigger aria-label="Default engine" className="min-h-11 w-48 sm:min-h-9">
                  <SelectValue>{() => chosen ? <><ProviderIcon engine={chosen.kind} aria-hidden />{chosen.label}</> : "Choose an engine"}</SelectValue>
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false} align="end" className="w-88 max-w-(--available-width)">
                  {options.map((option) => (
                    <SelectItem key={option.kind} value={option.kind} label={option.label} className="min-h-11 sm:min-h-9">
                      <ProviderIcon engine={option.kind} aria-hidden className="self-center" />
                      <span className="shrink-0">{option.label}</span>
                      {/* The account gives way first, so a narrow screen keeps one line and what is left. */}
                      <span className="w-0 flex-1 truncate text-right text-xs leading-5 text-muted-foreground">{option.detail}</span>
                      {(option.trouble ?? option.left) && <span className="shrink-0 text-xs leading-5 text-muted-foreground nums">{option.trouble ?? option.left}</span>}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </>
          ) : computers.length ? (
            <Button size="sm" nativeButton={false} render={<Link href={settingsHref({ section: "engines", find: first.find })} />}>{first.label}</Button>
          ) : undefined} />
      </SettingRows>
    </section>
  );
}
