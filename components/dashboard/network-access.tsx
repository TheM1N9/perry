"use client";

import { TriangleAlertIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useAction, useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { NetworkView } from "@/convex/network";
import type { RemoteOff, RemoteResult, RemoteState } from "@/lib/tailscale-serve";
import { errorText } from "@/lib/format";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { CommandLine } from "./common";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

/** How often the page asks again while Perry starts on his new address. */
const RESTART_POLL_MS = 1500;
/** A restart not picked up after this: `perry run` is older than this page, and is restarted from the desktop app instead. */
const RESTART_STUCK_MS = 20_000;

type Problem = { problem: string; fix?: string; detail?: string; command?: string };

/**
 * Who can reach Perry, in place of .env.local and commands (convex/network.ts):
 * "Let other devices reach Perry", a switch that has Perry listen on the
 * network and start himself again there, and "Reach Perry from anywhere",
 * Tailscale serving him over https. Settings → Devices shows it whole;
 * `compact` (adding a pet) only the switch.
 */
export function NetworkAccess({ compact = false, onChange }: { compact?: boolean; onChange?: (network: boolean) => void }) {
  const { dashboardKey } = useSession();
  const read = useAction(api.network.status, { refresh: false });
  const setAccess = useAction(api.network.setAccess);
  const [view, setView] = useState<NetworkView | null>(null);
  /** Turning it on or off, and since when: the switch shows what was asked for until Perry is back on it. */
  const [wanted, setWanted] = useState<{ on: boolean; since: number } | null>(null);
  const [asking, setAsking] = useState(false);
  const [stuck, setStuck] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const next = await read({ key: dashboardKey });
      setView(next);
      return next;
    } catch {
      // Perry is between servers while he restarts: asked again shortly.
      return null;
    }
  }, [read, dashboardKey]);

  useEffect(() => { void refresh(); }, [refresh]);

  // While Perry restarts on the new address, asked again until he answers on it.
  useEffect(() => {
    if (!wanted) return;
    let stopped = false;
    const timer = setInterval(() => {
      void refresh().then((next) => {
        if (stopped) return;
        // No answer at all counts towards "stuck" too: a dashboard that never came back is the case it is for.
        if (next && next.network === wanted.on) {
          setWanted(null);
          setStuck(false);
          onChange?.(next.network);
          toast.success(next.network ? "Other devices can reach Perry now." : "Perry listens on this computer alone now.");
        } else if (Date.now() - wanted.since > RESTART_STUCK_MS) setStuck(true);
      });
    }, RESTART_POLL_MS);
    return () => { stopped = true; clearInterval(timer); };
  }, [wanted, refresh, onChange]);

  const change = async (on: boolean) => {
    setAsking(false);
    setStuck(false);
    try {
      const result = await setAccess({ key: dashboardKey, on });
      if (result.restarting) setWanted({ on, since: Date.now() });
      else await refresh();
    } catch (cause) {
      toast.error(errorText(cause));
    }
  };

  // The local address, Tailscale and the phone relay can all be checked independently.
  const on = wanted ? wanted.on : view?.network;
  return (
    <div className="grid gap-4" data-network-access={!view ? "loading" : view.network ? "network" : "local"}>
      {!view ? <div className={cn("flex items-start gap-2 text-sm text-muted-foreground", !compact && "min-h-14")}><Spinner />Checking access…</div> : <div>
        <label className="flex cursor-pointer items-start justify-between gap-4">
          <span className="min-w-0">
            <span className="block text-sm font-medium">Let other devices reach Perry</span>
            <span className="mt-0.5 block text-xs text-pretty text-muted-foreground">
              {on ? "Your network and Tailscale can reach Perry. Each device still needs its own key." : "Only this computer can reach Perry."}
            </span>
          </span>
          <Switch checked={on} disabled={Boolean(wanted) || view.fromEnvironment} aria-label="Let other devices reach Perry" data-network-switch
            onCheckedChange={(next) => next ? setAsking(true) : void change(false)} />
        </label>
        {wanted && (
          <p className="mt-2 flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite" data-network-restarting>
            <Spinner />Restarting Perry {wanted.on ? "on your network" : "on this computer alone"}…
          </p>
        )}
        {stuck && (
          <p className="mt-2 flex items-start gap-1.5 text-sm text-muted-foreground" role="alert">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" />
            Perry didn&apos;t restart. In the Perry app&apos;s menu, choose Troubleshooting, then Restart Perry.
          </p>
        )}
        {view.fromEnvironment && (
          <p className="mt-2 text-xs text-muted-foreground">Set where Perry is started, so it can&apos;t be changed here.</p>
        )}
        {!compact && view.network && view.addresses.length > 0 && (
          <p className="mt-2 text-xs break-all text-muted-foreground" data-network-addresses>Also at {view.addresses.join(", ")}</p>
        )}
      </div>}
      {!compact && <RemoteAccess />}
      {!compact && <Anywhere />}
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Let other devices reach Perry?</AlertDialogTitle>
            <AlertDialogDescription>
              Anyone on your network can open Perry&apos;s page and try a key, and a local network isn&apos;t encrypted. Use one you trust, or Tailscale. Perry restarts.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void change(true)}>Turn on</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** "Reach Perry from anywhere": an https address on the owner's tailnet (lib/tailscale-serve.ts). */
function RemoteAccess() {
  const { dashboardKey } = useSession();
  const read = useAction(api.network.remoteStatus, { refresh: false });
  const set = useAction(api.network.setRemote);
  const [state, setState] = useState<RemoteState | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);

  // A failed read keeps what was shown (a "Turn off" stays reachable) and says why.
  const refresh = useCallback(() => read({ key: dashboardKey }).then((next) => { setState(next); return true; }, (cause) => {
    setProblem({ problem: "Couldn't check Tailscale from Perry.", detail: errorText(cause) });
    return false;
  }), [read, dashboardKey]);
  useEffect(() => { void refresh(); }, [refresh]);

  const turn = async (on: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await set({ key: dashboardKey, on }) as RemoteResult | RemoteOff;
      if ("problem" in result) setProblem(result);
      else if ("message" in result && !result.ok) setProblem({ problem: result.message, fix: result.fix, detail: result.detail });
      else if ("url" in result) toast.success(`Perry is at ${result.url}`);
      else if ("message" in result) toast.success(result.message);
      await refresh();
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border-t pt-4" data-remote-access={state?.url ? "on" : "off"}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Reach Perry from anywhere</p>
          <p className="mt-0.5 text-xs text-pretty text-muted-foreground">
            {state?.url ? <>At <span className="break-all font-mono" data-remote-url>{state.url}</span>, on your Tailscale network.</>
              : "A private HTTPS address on your Tailscale network."}
          </p>
          {state?.stale && <p className="mt-1 text-xs text-muted-foreground">{state.stale} no longer reaches Perry. Set it up again.</p>}
          {state && !state.installed && <p className="mt-1 text-xs text-muted-foreground">Needs <a className="link" href="https://tailscale.com/download" target="_blank" rel="noreferrer">Tailscale</a> on this computer and your phone.</p>}
        </div>
        {state?.url ? (
          state.ours && <Button variant="outline" disabled={busy} onClick={() => void turn(false)}>{busy && <Spinner />}Turn off</Button>
        ) : (
          <Button variant="outline" disabled={busy} onClick={() => void turn(true)} data-remote-on>{busy && <Spinner />}Set up</Button>
        )}
      </div>
      {problem && (
        <div className="mt-3 flex items-start gap-1.5 text-sm" role="alert" data-remote-problem>
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" />
          <div className="grid gap-1">
            <p>{problem.problem}</p>
            {problem.fix && <p className="text-muted-foreground">{problem.fix}</p>}
            {problem.command && (
              <div className="mt-1 grid max-w-md gap-2">
                <CommandLine>{problem.command}</CommandLine>
                {/* Done there, it is asked again here: the same Set up, which now goes through. */}
                <Button size="sm" className="justify-self-start" disabled={busy} onClick={() => void turn(true)} data-remote-recheck>{busy && <Spinner />}I&apos;ve done it</Button>
              </div>
            )}
            {problem.detail && <pre className="max-h-32 overflow-auto whitespace-pre-wrap text-xs text-muted-foreground">{problem.detail}</pre>}
          </div>
        </div>
      )}
    </div>
  );
}

/** The same without Tailscale: paired phones reach this computer over iroh (convex/anywhere.ts). */
function Anywhere() {
  const { dashboardKey } = useSession();
  const view = useQuery(api.devices.list, { key: dashboardKey })?.anywhere;
  const set = useMutation(api.anywhere.set);
  const [busy, setBusy] = useState(false);
  const turn = async (on: boolean) => {
    setBusy(true);
    try { await set({ key: dashboardKey, on }); } catch (cause) { toast.error(errorText(cause)); } finally { setBusy(false); }
  };
  const said = !view ? null : !view.available ? "Not available on Intel Macs yet." : view.state === "starting" ? "Connecting…" : view.problem ?? "Your phone needs a newer Perry app for this.";
  return (
    <div className="border-t pt-4" data-anywhere={view?.state ?? "loading"}>
      <label className="flex items-start justify-between gap-4">
        <span className="min-w-0">
          <span className="block text-sm font-medium">Reach Perry without Tailscale</span>
          {said && <span className="mt-0.5 block text-xs text-pretty text-muted-foreground" aria-live="polite">{said}</span>}
        </span>
        <Switch checked={view?.on ?? false} disabled={!view?.available || busy} aria-label="Reach Perry without Tailscale" onCheckedChange={(on) => void turn(on)} />
      </label>
    </div>
  );
}
