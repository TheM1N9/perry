"use client";

import Link from "next/link";
import { toast } from "sonner";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { EngineView } from "@/convex/engines";
import { ENGINE_LABELS, RUNNABLE_ENGINES, type EngineKind } from "@/convex/lib/engines";
import { FRESH_MS, newestUsage, standing, usedNow, type EngineUsage } from "@/convex/lib/usage";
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

type Computer = { id: Id<"runners">; name: string; online: boolean; engines: EngineView[] };

/** Installed and signed in on that computer, and not too old for Perry: it can be the default, though its computer may be off now. */
export const isConnected = (engine: EngineView) => engine.installed && engine.signedIn && engine.update?.need !== "required";

/** The account an engine is signed in to there. One with no email could be any account, so it stands alone. */
const accountOf = (computer: { id: string }, engine: EngineView) => engine.auth.email ? `${engine.auth.label ?? ""} ${engine.auth.email}` : computer.id;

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

function leftOf(usage: EngineUsage, now: number): string | undefined {
  const { limits } = usage;
  const { level, window } = standing(usage, now);
  if (level === "out") return "Used up";
  return limits && window && now - limits.at < FRESH_MS ? `${Math.max(0, 100 - Math.round(usedNow(window, now)))}% left` : undefined;
}

/** Of the computers an engine can't answer on, the one closest to it: what is in the way there, and its row further down. */
function nearest(on: Array<{ computer: Computer; engine: EngineView }>): Pick<DefaultOption, "fix"> & { trouble: string } | undefined {
  // An update comes before an install, and an install before a computer it can't be installed on from here.
  const far = ({ computer, engine }: (typeof on)[number]) => distance(engine, computer.online) + (engine.installed || engine.update?.need === "required" ? 0 : engine.installable ? 0.25 : 0.5);
  const first = [...on].sort((a, b) => far(a) - far(b))[0];
  if (!first) return undefined;
  const { computer, engine } = first;
  const [trouble, way] = !computer.online ? [`${computer.name} offline`]
    : engine.update?.need === "required" ? ["Update required", "Update"]
    : !engine.installed ? ["Not installed", engine.installable && "Install"]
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
      const readings = plans.find((item) => item.kind === kind)?.readings;
      // With no email to tell them apart, two computers on the same plan are one name, not two accounts.
      const signedIn = usable.filter(({ engine: { auth } }) => auth.label || auth.type);
      const held = new Set(signedIn.map(({ engine: { auth } }) => `${auth.label ?? "Signed in"}${auth.plan ? ` ${auth.plan[0].toUpperCase()}${auth.plan.slice(1)}` : ""}`));
      const emails = new Set(signedIn.flatMap(({ engine }) => engine.auth.email ?? []));
      const named = held.size > 1 || emails.size > 1 ? `${Math.max(held.size, emails.size)} accounts` : [...held][0] ?? "Free models";
      return [{
        kind, label,
        detail: usable.length < computers.length ? `${named} · ${names}` : named,
        // What is left is one account's: with two there is no one number.
        left: accounts.size === 1 ? leftOf(newestUsage(connected.filter(({ computer, engine }) => accounts.has(accountOf(computer, engine))).flatMap(({ computer }) => readings?.[computer.id] ?? [])), now) : undefined,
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
  // With nothing to choose, an engine signed in but too old for Perry is nearer than one to sign in to: it is updated from here while its computer is on.
  const old = options.length ? [] : computers.flatMap((computer) => computer.engines.map((engine) => ({ computer, engine }))).filter(({ engine }) => engine.signedIn && engine.update?.need === "required");
  const update = old.find(({ computer }) => computer.online);
  const first = update ? { label: `Update ${update.engine.label}`, find: `${update.engine.label} on ${update.computer.name}` } : { label: "Sign in to an engine", find: "Engines" };
  const choose = (engine: EngineKind | null) => {
    if (!engine || engine === current) return;
    void setDefault({ key: dashboardKey, engine })
      .then(() => toast.success(`Perry now uses ${ENGINE_LABELS[engine]} by default.`), (cause) => toast.error(`Couldn't change the default engine. ${errorText(cause)}`));
  };
  return (
    <section aria-label="Default engine" className="scroll-mt-16 rounded-sm outline-offset-8 outline-primary/50 data-found:outline-2">
      <SettingRows>
        <SettingRow label="Default engine" tip="For new chats, phone messages, schedules and tasks. Chats already started keep theirs."
          description={old.length ? `${(update ?? old[0]).engine.label} is too old for Perry.` : !options.length ? "No engine is signed in." : !current ? "Choose one to start chatting." : undefined}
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

/**
 * Settings → Engines, under the default: the engine for chats with other people and the work that reads your
 * accounts with no shell or files (the heartbeat). Among the engines a computer can lock down only, so Perry never
 * picks one: unset, the default engine serves while it can be locked down, and otherwise Perry asks here.
 */
export function GuestEngine() {
  const { dashboardKey } = useSession();
  const now = useNow(30_000);
  const current = useQuery(api.dashboard.getGuestEngine, { key: dashboardKey });
  const preferred = useQuery(api.dashboard.getDefaultEngine, { key: dashboardKey });
  const computers = useQuery(api.engines.list, { key: dashboardKey });
  const { value: plans } = usePlans();
  const setGuest = useMutation(api.dashboard.setGuestEngine).withOptimisticUpdate((store, args) => {
    store.setQuery(api.dashboard.getGuestEngine, { key: args.key }, args.engine);
  });
  // Settings waits for all of them before it shows this (EnginesSection).
  if (current === undefined || preferred === undefined || computers === undefined) return null;
  const lockable = computers.map((computer) => ({ ...computer, engines: computer.engines.filter((engine) => engine.lockable) }));
  // With none chosen, the default serves while a computer can lock it down, signed in or not (routing's lockedEngine).
  const lockableKinds = new Set(lockable.flatMap((computer) => computer.engines.map((engine) => engine.kind)));
  const defaultLocks = Boolean(preferred && lockableKinds.has(preferred));
  const shown = current ?? (defaultLocks && preferred ? preferred : null);
  const options = defaultOptions(lockable, plans?.engines ?? [], shown, now);
  const chosen = options.find((option) => option.kind === shown);
  const names = [...new Set(lockable.flatMap((computer) => computer.engines.map((engine) => engine.label)))].sort().join(" and ");
  // With none chosen, the default serves while it can be locked down; otherwise Perry waits to be told.
  const serving = !current && defaultLocks && preferred;
  const description = !options.length ? "No engine that can be locked down is on a connected computer."
    : serving ? `${ENGINE_LABELS[preferred]}, your default engine, serves them until you choose one.`
      : !current ? `${preferred ? `${ENGINE_LABELS[preferred]}, your default engine, can't be locked down. ` : ""}Choose one.${names ? ` Only ${names} can be locked down.` : ""}`
        : preferred && !defaultLocks ? `${ENGINE_LABELS[preferred]}, your default engine, can't be locked down, so it can't take them.`
          : undefined;
  /** Back to the default engine serving them: only while it can be locked down; otherwise Perry would ask again. */
  const useDefault = () => {
    void setGuest({ key: dashboardKey, engine: null })
      .then(() => toast.success("Chats with other people now follow your default engine."), (cause) => toast.error(`Couldn't change the engine for chats with other people. ${errorText(cause)}`));
  };
  const choose = (engine: EngineKind | null) => {
    if (!engine || engine === current) return;
    void setGuest({ key: dashboardKey, engine })
      .then(() => toast.success(`Chats with other people now use ${ENGINE_LABELS[engine]}.`), (cause) => toast.error(`Couldn't change the engine for chats with other people. ${errorText(cause)}`));
  };
  return (
    <section aria-label="Engine for chats with other people" className="mt-6 scroll-mt-16 rounded-sm outline-offset-8 outline-primary/50 data-found:outline-2">
      <SettingRows>
        <SettingRow label="Engine for chats with other people" tip="Also used for the heartbeat and other work that reads your accounts with no shell or file access. Only engines that can be locked down are listed."
          description={description}
          control={options.length ? (
            <>
              {chosen?.trouble && <StatusBadge tone="warning">{chosen.trouble}</StatusBadge>}
              {chosen?.fix && <Button size="sm" variant="outline" nativeButton={false} render={<Link href={chosen.fix.href} />}>{chosen.fix.label}</Button>}
              {current && defaultLocks && <Button size="sm" variant="ghost" onClick={useDefault}>Use my default engine</Button>}
              <Select modal={false} items={options.map(({ kind, label }) => ({ value: kind, label }))} value={current} onValueChange={choose}>
                <SelectTrigger aria-label="Engine for chats with other people" className="min-h-11 w-48 sm:min-h-9">
                  <SelectValue>{() => chosen ? <><ProviderIcon engine={chosen.kind} aria-hidden />{chosen.label}</> : serving ? <><ProviderIcon engine={preferred} aria-hidden />{ENGINE_LABELS[preferred]}</> : "Choose an engine"}</SelectValue>
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false} align="end" className="w-88 max-w-(--available-width)">
                  {options.map((option) => (
                    <SelectItem key={option.kind} value={option.kind} label={option.label} className="min-h-11 sm:min-h-9">
                      <ProviderIcon engine={option.kind} aria-hidden className="self-center" />
                      <span className="shrink-0">{option.label}</span>
                      <span className="w-0 flex-1 truncate text-right text-xs leading-5 text-muted-foreground">{option.detail}</span>
                      {(option.trouble ?? option.left) && <span className="shrink-0 text-xs leading-5 text-muted-foreground nums">{option.trouble ?? option.left}</span>}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </>
          ) : undefined} />
      </SettingRows>
    </section>
  );
}
