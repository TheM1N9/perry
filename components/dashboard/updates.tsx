"use client";

import { AlertCircleIcon, ChevronRightIcon, CircleCheckIcon, MonitorIcon, RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useAction, useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { UpdateView } from "@/convex/updates";
import { ago, errorText, useNow } from "@/lib/format";
import { DEVICE_REFUSAL, useDashboardKey, useSession } from "@/lib/session";
import { UPDATING, updateProblem, updateWords, type UpdateKind } from "@/lib/update-text";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ListSkeleton, Section, SettingRow, SettingRows } from "./common";
import { beginRun, currentRun, endRun, failRun, handOver, rememberUpdated, takeUpdated, useUpdateFailure, useUpdateRun, type UpdateFailure, type UpdateRun } from "./update-run";
import { useVersionNotice } from "./version-notice";

/** Installing takes a build and a restart; this long without Perry answering as the new version, and the owner is told. */
const GIVE_UP_MS = 20 * 60_000;
const TOAST_PROGRESS = "update-progress";
const TOAST_FAILED = "update-failed";

type Last = NonNullable<UpdateView["last"]>;
export type UpdateState = { kind: UpdateKind; message?: string; details?: string };

/** The first line of what went wrong, for a headline; the rest is for the technical details. */
const firstLine = (text: string) => text.split("\n")[0].trim().slice(0, 240);
const lastDetails = (last: Last) => [last.error, last.log].filter(Boolean).join("\n\n") || undefined;
const lastMessage = (last: Last) => last.error ? firstLine(last.error) : "Perry couldn’t install the update, so he’s still on the old version.";

/**
 * Where the update stands, from what the server says (`view`), what this tab has asked for (`run`) and what went wrong
 * (`failure`). One answer for the sidebar's button, Settings and the pet.
 */
export function updateState(view: UpdateView | undefined, run: UpdateRun | null, failure: UpdateFailure | null, reloadRequired: boolean): UpdateState {
  if (!view) return { kind: "loading" };
  const result = run?.step === "installing" && view.last && view.last.id !== run.previous ? view.last : undefined;
  if (reloadRequired) return { kind: run ? "reloading" : "reload" };
  if (result?.ok) return { kind: "reloading" };
  if (result) return { kind: "failed", message: lastMessage(result), details: lastDetails(result) };
  // What this tab was told once is not the truth for long: another window may have tried again since, or the update be gone.
  const moving = view.state !== "idle" && view.state !== "ready";
  if (failure && !moving && view.behind > 0 && failure.sha === view.latest?.sha) return { kind: "failed", message: failure.message, details: failure.details };
  if (run?.step === "starting") return { kind: view.state === "downloading" || view.behind > 0 ? "downloading" : "checking" };
  // Handed over and not begun is the same as begun, to the owner: it takes a moment.
  if (view.state === "updating" || (view.state === "waiting" && !view.busy)) return { kind: "installing" };
  if (view.state === "waiting") return { kind: "waiting" };
  if (view.state === "downloading") return { kind: "downloading" };
  if (run?.step === "installing") return { kind: "installing" };
  if (view.last && !view.last.ok && view.behind > 0 && !view.problem) return { kind: "failed", message: lastMessage(view.last), details: lastDetails(view.last) };
  if (view.behind > 0 && !view.supervised) return { kind: "manual" };
  if (view.problem) return { kind: "problem", message: updateProblem(view.problem) };
  return { kind: view.behind > 0 ? "available" : "current" };
}

let reloading = false;
const reloadPage = () => {
  if (reloading) return;
  reloading = true;
  rememberUpdated();
  window.location.reload();
};

/**
 * One click updates Perry: `start` (convex/updates.ts) looks for the update if need be, fetches it and hands it over to
 * be installed, and this page reloads by itself once the new version answers. What this tab has asked for is shared
 * (update-run.ts), so every button on the page agrees on where the update is.
 */
export function useUpdates() {
  const key = useDashboardKey();
  const view = useQuery(api.updates.status, { key });
  const start = useAction(api.updates.start);
  const reloadRequired = useVersionNotice(view?.uiVersion);
  const run = useUpdateRun();
  const failure = useUpdateFailure();
  const state = updateState(view, run, failure, reloadRequired);
  const last = useRef(view?.last);
  last.current = view?.last;
  const latest = useRef(view?.latest?.sha);
  latest.current = view?.latest?.sha;

  // The update was installed, or didn't finish: end it here, once, whichever of the page's buttons sees it first.
  useEffect(() => {
    const now = currentRun();
    if (now?.step !== "installing") return;
    const result = view?.last && view.last.id !== now.previous ? view.last : undefined;
    if (reloadRequired || result?.ok) { endRun(); reloadPage(); }
    else if (result) failRun(lastMessage(result), lastDetails(result), result.to ?? latest.current);
  }, [view?.last, reloadRequired, run]);

  // Perry never answering as the new version is said, not waited on for good. Waiting for his work to end is no fault.
  const waiting = view?.state === "waiting" && Boolean(view.busy);
  useEffect(() => {
    if (run?.step !== "installing" || waiting) return;
    const { since } = run;
    const timer = window.setTimeout(() => {
      if (currentRun()?.since === since) failRun("Perry didn’t come back in time. If this page doesn’t reload, choose Troubleshooting, then Restart Perry, in the Perry app’s menu.", undefined, latest.current);
    }, GIVE_UP_MS);
    return () => window.clearTimeout(timer);
  }, [run, waiting]);

  const update = useCallback(async (): Promise<"current" | "waiting" | "installing" | "reload" | "failed" | "busy"> => {
    if (reloadRequired) { window.location.reload(); return "reload"; }
    if (currentRun()) return "busy";
    beginRun();
    try {
      const result = await start({ key });
      if (result.outcome === "current") { endRun(); return "current"; }
      handOver(result.sha, last.current?.id);
      return result.outcome;
    } catch (cause) {
      failRun(errorText(cause), undefined, latest.current);
      return "failed";
    }
  }, [key, start, reloadRequired]);

  return { view, ...state, update, reloadRequired };
}

/** A compact update control beside the account and notification buttons; none in a paired device's dashboard view, which doesn't update Perry. */
export function UpdateControl({ className }: { className?: string }) {
  return useSession().device ? null : <OwnerUpdateControl className={className} />;
}

function OwnerUpdateControl({ className }: { className?: string }) {
  const { view, kind, message, update } = useUpdates();
  const run = useUpdateRun();
  const failure = useUpdateFailure();
  const router = useRouter();
  const busy = UPDATING.has(kind);
  const words = updateWords(kind, { busy: view?.busy, title: view?.latest?.title, message });
  const dot = kind === "available" || kind === "reload" ? "bg-primary" : kind === "failed" ? "bg-destructive" : null;
  const again = useRef(update);
  again.current = update;

  // What this tab asked for shows as one toast that follows it, kept while Perry restarts and gone with the reload.
  const asked = Boolean(run);
  useEffect(() => {
    if (!asked) { toast.dismiss(TOAST_PROGRESS); return; }
    toast.dismiss(TOAST_FAILED);
    toast.loading(words.title, { id: TOAST_PROGRESS, description: words.detail, duration: Infinity });
  }, [asked, words.title, words.detail]);
  useEffect(() => () => { toast.dismiss(TOAST_PROGRESS); toast.dismiss(TOAST_FAILED); }, []);

  // A new failure is said with the way out.
  const failureId = failure?.id;
  useEffect(() => {
    if (!failureId || !failure) return;
    toast.error("Couldn’t update Perry", { id: TOAST_FAILED, description: failure.message, duration: 30_000, action: { label: "Try again", onClick: () => void again.current() } });
    // The failure itself is what to react to, not its text changing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [failureId]);

  // The page reloaded because Perry updated.
  useEffect(() => {
    if (takeUpdated()) toast.success("Perry updated", { description: "You’re on the new version." });
  }, []);

  const activate = async () => {
    if (busy || kind === "loading") return;
    if (kind === "manual") { router.push("/settings/general"); return; }
    if ((await update()) === "current") toast.success("Perry is up to date.");
  };
  const label = kind === "available" ? "Update Perry" : kind === "current" ? "Check for updates" : kind === "failed" || kind === "problem" ? "Try again" : words.title;
  const tip = kind === "available" || kind === "current" || kind === "failed" || kind === "problem" ? { title: label, detail: kind === "current" ? "" : words.detail } : words;
  return <Tooltip>
    <TooltipTrigger render={<Button type="button" variant="ghost" size="icon" aria-label={label} aria-disabled={busy || kind === "loading" || undefined}
      data-update-control data-update-state={kind} aria-busy={busy}
      onClick={() => void activate()}
      className={cn("relative shrink-0 touch-manipulation rounded-full text-muted-foreground max-md:size-9", busy && "cursor-progress", className)} />}>
      {busy ? <Spinner className="size-4" /> : <RefreshCwIcon className="size-4" />}
      {dot && <span aria-hidden data-update-dot className={cn("absolute top-1 right-1 size-2 rounded-full ring-2 ring-sidebar", dot)} />}
    </TooltipTrigger>
    <TooltipContent side="top"><span className="grid"><span className="font-medium">{tip.title}</span>{tip.detail && <span className="opacity-80">{tip.detail}</span>}</span></TooltipContent>
  </Tooltip>;
}

/** Which version of the desktop app this is (the app's preload marks it on <html>), or nothing in a plain browser. */
function useDesktopVersion(): string | null {
  return useSyncExternalStore(() => () => {}, () => document.documentElement.dataset.desktopVersion ?? null, () => null);
}

function DesktopVersion() {
  const version = useDesktopVersion();
  if (version === null) return null;
  return <SettingRow data-desktop-version={version} label={<span className="flex items-center gap-2"><MonitorIcon aria-hidden className="size-4 text-muted-foreground" />Perry desktop app</span>}
    description={version === "development" ? "Development build" : `Version ${version}`} />;
}

export function Updates() {
  const { device } = useSession();
  // A paired device's dashboard view is told it can't, not offered buttons that fail (server/devices.ts). The phone app updates Perry from its own Settings.
  if (device) return <Section title="Updates"><SettingRows><DesktopVersion /><p className="text-sm text-pretty text-muted-foreground" data-device-refused>{DEVICE_REFUSAL}</p></SettingRows></Section>;
  return <OwnerUpdates />;
}

function OwnerUpdates() {
  const key = useDashboardKey();
  const { view, kind, message, details, update } = useUpdates();
  const setAuto = useMutation(api.updates.setAuto).withOptimisticUpdate((store, args) => {
    const current = store.getQuery(api.updates.status, { key: args.key });
    if (current) store.setQuery(api.updates.status, { key: args.key }, { ...current, auto: args.on });
  });
  const now = useNow();
  const busy = UPDATING.has(kind);
  const words = updateWords(kind, { busy: view?.busy, title: view?.latest?.title, message, checked: view?.checkedAt ? ago(view.checkedAt, now) : undefined });
  const button = kind === "available" ? "Update now" : kind === "failed" || kind === "problem" ? "Try again" : kind === "reload" ? "Reload" : kind === "current" ? "Check for updates" : null;
  return <Section title="Updates">
    {view === undefined ? <ListSkeleton rows={1} /> : <SettingRows>
      <SettingRow data-update-state={kind} aria-live="polite"
        label={<span className="flex items-center gap-2">{busy ? <Spinner className="size-4" /> : kind === "failed" || kind === "problem" ? <AlertCircleIcon aria-hidden className="size-4 text-destructive" /> : kind === "current" ? <CircleCheckIcon aria-hidden className="size-4 text-muted-foreground" /> : null}{words.title}</span>}
        description={words.detail || undefined}
        control={button && <Button size="sm" variant={kind === "available" || kind === "reload" || kind === "failed" ? "default" : "outline"} className="min-h-11 sm:min-h-9" data-update-action onClick={() => void update()}>
          <RefreshCwIcon />{button}
        </Button>}>
        {kind === "failed" && details && <TechnicalDetails details={details} />}
      </SettingRow>
      <SettingRow label="Install overnight" htmlFor="updates-auto"
        control={<Switch id="updates-auto" checked={view.auto} aria-label="Install updates overnight" onCheckedChange={(on) => void setAuto({ key, on }).catch((cause) => toast.error(errorText(cause)))} />} />
      <DesktopVersion />
    </SettingRows>}
  </Section>;
}

function TechnicalDetails({ details }: { details: string }) {
  return <Collapsible className="mt-1" data-last-update="failed">
    <CollapsibleTrigger className="group flex min-h-11 touch-manipulation cursor-pointer items-center gap-1 rounded-md text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
      <ChevronRightIcon className="size-3.5 transition-transform group-data-panel-open:rotate-90 motion-reduce:transition-none" aria-hidden />Technical details
    </CollapsibleTrigger>
    <CollapsibleContent><ScrollArea className="border-l border-border" viewportClassName="max-h-64">
      <pre className="px-3 py-1 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{details}</pre>
    </ScrollArea></CollapsibleContent>
  </Collapsible>;
}
