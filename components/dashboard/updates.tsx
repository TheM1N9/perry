"use client";

import { ChevronRightIcon, DownloadIcon, RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useAction, useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { UpdateView } from "@/convex/updates";
import { ago, errorText, useNow } from "@/lib/format";
import { DEVICE_REFUSAL, useDashboardKey, useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ActionButton, ListSkeleton, Section } from "./common";
import { RestartToFinish } from "./restart-to-finish";
import { useVersionNotice } from "./version-notice";

const RELOAD = "perry.update.reload";

export const updateReady = (view: UpdateView | undefined): boolean =>
  Boolean(view && view.supervised && view.behind > 0 && !view.problem && (view.state === "idle" || view.state === "ready"));

/** Installation is server-owned. The marker identifies the tab to reload afterward. */
export function useUpdates() {
  const key = useDashboardKey();
  const view = useQuery(api.updates.status, { key });
  const request = useMutation(api.updates.update);
  const fetchUpdate = useAction(api.updates.download);
  const reloadRequired = useVersionNotice(view?.uiVersion);
  const downloading = useRef(false);
  const installing = useRef(false);
  const pendingReload = useRef<{ sha: string; previous?: string } | null>(null);

  useEffect(() => {
    let pending = pendingReload.current;
    if (!pending) {
      try { pending = JSON.parse(sessionStorage.getItem(RELOAD) ?? "null"); }
      catch { try { sessionStorage.removeItem(RELOAD); } catch { /* storage blocked: nothing to forget */ } }
    }
    if (!pending) return;
    const clear = () => { pendingReload.current = null; try { sessionStorage.removeItem(RELOAD); } catch { /* storage blocked: nothing to clear */ } };
    if (reloadRequired) { clear(); window.location.reload(); return; }
    if (!view?.last || view.last.id === pending.previous) return;
    if (!view.last.ok) { clear(); return; }
    if (view.last.to !== pending.sha) return;
    clear();
    window.location.reload();
  }, [view?.last, reloadRequired]);

  const download = useCallback(async (): Promise<string> => {
    if (downloading.current) return "Downloading the update…";
    downloading.current = true;
    try {
      const result = await fetchUpdate({ key });
      return result.ready ? "Update downloaded. Reload when you’re ready to install." : "Update check complete.";
    } finally { downloading.current = false; }
  }, [key, fetchUpdate]);

  const install = useCallback(async (): Promise<string> => {
    if (reloadRequired) { window.location.reload(); return "Reloading…"; }
    if (installing.current) return "Installing the update…";
    const sha = view?.downloaded?.sha;
    if (!sha) throw new Error("Download the update first.");
    installing.current = true;
    try {
      pendingReload.current = { sha, previous: view?.last?.id };
      try { sessionStorage.setItem(RELOAD, JSON.stringify(pendingReload.current)); } catch { /* storage blocked: the reload is still tracked in memory */ }
      const { waitingFor } = await request({ key, expectedSha: sha });
      return waitingFor ? "Perry will install the update when the current work finishes." : "Installing the update. This page will reload when it’s ready.";
    } catch (error) {
      pendingReload.current = null;
      try { sessionStorage.removeItem(RELOAD); } catch { /* storage blocked: nothing to clear */ }
      throw error;
    } finally { installing.current = false; }
  }, [key, request, reloadRequired, view?.downloaded?.sha, view?.last?.id]);

  const update = view?.state === "ready" || reloadRequired ? install : download;
  return { view, update, download, install, reloadRequired };
}

/** A compact update control beside the account and notification buttons; none in a paired device's dashboard view, which may not update Perry. */
export function UpdateControl() {
  return useSession().device ? null : <OwnerUpdateControl />;
}

function OwnerUpdateControl() {
  const { view, download, install, reloadRequired } = useUpdates();
  const key = useDashboardKey();
  const check = useAction(api.updates.check);
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const ready = view?.state === "ready" || reloadRequired;
  const busy = pending || (!reloadRequired && (view?.state === "downloading" || view?.state === "waiting" || view?.state === "updating"));
  const available = Boolean(view && view.behind > 0);
  const blocked = available && (!view?.supervised || Boolean(view?.problem));
  const label = reloadRequired ? "Reload Perry" : view?.state === "downloading" ? "Downloading update" : view?.state === "waiting" ? "Waiting to install update"
    : view?.state === "updating" ? "Installing update" : ready ? "Reload to install update" : blocked ? "Review update" : available ? "Download update" : "Check for updates";
  const activate = async () => {
    if (inFlight.current || busy) return;
    if (!ready && blocked) { router.push("/settings/general"); return; }
    inFlight.current = true;
    setPending(true);
    try {
      if (ready) toast.success(await install());
      else if (available) toast.success(await download());
      else { await check({ key }); toast.info("Update check complete."); }
    } catch { toast.error("Couldn’t update Perry. Try again in Settings."); }
    finally { inFlight.current = false; setPending(false); }
  };
  return <Tooltip>
    <TooltipTrigger render={<Button type="button" variant="ghost" size="icon" disabled={!view || busy} aria-label={label}
      data-update-control data-update-state={view?.state ?? "loading"} aria-busy={busy} onClick={() => void activate()}
      className={cn("relative shrink-0 touch-manipulation text-muted-foreground before:absolute before:-inset-1.5",
        available && !busy && !ready && "text-destructive hover:text-destructive")} />}>
      {busy ? <Spinner className="size-4" /> : !ready && available ? <DownloadIcon className="size-4" /> : <RefreshCwIcon className="size-4" />}
    </TooltipTrigger>
    <TooltipContent side="top">{label}</TooltipContent>
  </Tooltip>;
}

export function Updates() {
  const { device } = useSession();
  // Perry updates only from its own computer (server/devices.ts): a paired device is told so, not offered buttons that fail.
  if (device) return <Section title="Updates" icon={<DownloadIcon />}><p className="text-sm text-pretty text-muted-foreground" data-device-refused>{DEVICE_REFUSAL}</p></Section>;
  return <OwnerUpdates />;
}

function OwnerUpdates() {
  const key = useDashboardKey();
  const { view, update, reloadRequired } = useUpdates();
  const setAuto = useMutation(api.updates.setAuto).withOptimisticUpdate((store, args) => {
    const current = store.getQuery(api.updates.status, { key: args.key });
    if (current) store.setQuery(api.updates.status, { key: args.key }, { ...current, auto: args.on });
  });
  const check = useAction(api.updates.check);
  const now = useNow();
  const busy = !reloadRequired && (view?.state === "downloading" || view?.state === "waiting" || view?.state === "updating");
  return <Section title="Updates" icon={<DownloadIcon />} tip="Updates download while you work. Choose Reload to install when you’re ready.">
    {view === undefined ? <ListSkeleton rows={1} /> : <div className="grid gap-3">
      {view.supervisorBehind && !busy && !reloadRequired && <RestartToFinish />}
      <div className="flex flex-wrap items-center gap-3" data-update-state={view.state}>
        <div className="min-w-0 flex-1">
          <h3 className="flex items-center gap-2 text-sm font-medium">{busy && <Spinner className="size-4" />}{headline(view, reloadRequired)}</h3>
          <p className="mt-0.5 text-xs text-pretty text-muted-foreground">{detail(view, now, reloadRequired)}</p>
        </div>
        {reloadRequired || updateReady(view)
          ? <ActionButton size="sm" className="min-h-11 sm:min-h-9" action={async () => toast.success(await update())}>{reloadRequired || view.state === "ready" ? <RefreshCwIcon /> : <DownloadIcon />}{reloadRequired || view.state === "ready" ? "Reload to install" : "Download"}</ActionButton>
          : !busy && <ActionButton variant="outline" size="sm" className="min-h-11 sm:min-h-9" aria-label="Check for updates" action={() => check({ key })}><RefreshCwIcon />Check</ActionButton>}
      </div>
      <label className="flex min-h-11 items-center justify-between gap-3 border-t pt-3 text-sm">
        Install overnight
        <Switch checked={view.auto} aria-label="Install updates overnight" onCheckedChange={(on) => void setAuto({ key, on }).catch((cause) => toast.error(errorText(cause)))} />
      </label>
      {view.last && !view.last.ok && <LastUpdate last={view.last} now={now} />}
    </div>}
  </Section>;
}

function headline(view: UpdateView, reloadRequired: boolean) {
  if (view.state === "updating") return "Installing update…";
  if (view.state === "waiting") return "Waiting to install";
  if (view.state === "downloading") return "Downloading update…";
  if (view.state === "ready" || reloadRequired) return "Ready to install";
  if (view.behind > 0) return "Update available";
  return view.problem ? "Couldn’t check for updates" : view.checkedAt ? "You’re up to date" : "Check for a new version";
}

function detail(view: UpdateView, now: number, reloadRequired: boolean): string {
  if (view.state === "updating") return "This page reloads when ready.";
  if (view.state === "waiting") return "Installs when current work finishes.";
  if (view.state === "downloading") return "You can keep working.";
  if (reloadRequired) return "Reload to use the new version.";
  if (view.problem) {
    if (/changes.*committed|commit or stash/i.test(view.problem)) return "Save your local changes before updating Perry.";
    if (/commits of its own|following a branch|git checkout|git isn't working/i.test(view.problem)) return "This copy of Perry needs a manual update.";
    return "Perry couldn’t reach the update service. Try again.";
  }
  if (!view.supervised) return "Start Perry in the background to install updates here.";
  if (view.state === "ready") return "Downloaded. Reload to install.";
  if (view.behind > 0) return "Download, then reload to install.";
  return view.checkedAt ? `Checked ${ago(view.checkedAt, now)}.` : "";
}

function LastUpdate({ last, now }: { last: NonNullable<UpdateView["last"]>; now: number }) {
  return <div className="text-sm" data-last-update={last.ok ? "ok" : "failed"}>
    <p className={last.ok ? "text-muted-foreground" : "text-destructive"}>{last.ok ? `Last updated ${ago(last.at, now)}.` : "The update couldn’t be installed. Try again."}</p>
    {!last.ok && (last.error || last.log) && <Collapsible className="mt-1">
      <CollapsibleTrigger className="group flex min-h-11 touch-manipulation cursor-pointer items-center gap-1 rounded-md text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronRightIcon className="size-3.5 transition-transform group-data-panel-open:rotate-90 motion-reduce:transition-none" aria-hidden />Technical details
      </CollapsibleTrigger>
      <CollapsibleContent><ScrollArea className="border-l border-border" viewportClassName="max-h-64">
        <pre className="px-3 py-1 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{[last.error, last.log].filter(Boolean).join("\n\n")}</pre>
      </ScrollArea></CollapsibleContent>
    </Collapsible>}
  </div>;
}
