"use client";

import { GlobeIcon, TriangleAlertIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useAction } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { NetworkView } from "@/convex/network";
import type { RemoteOff, RemoteResult, RemoteState } from "@/lib/tailscale-serve";
import { errorText } from "@/lib/format";
import { useSession } from "@/lib/session";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { CommandLine } from "./common";
import { RestartToFinish } from "./restart-to-finish";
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
 * `compact` (adding a pet or a synced computer) only the switch.
 */
export function NetworkAccess({ compact = false, onChange }: { compact?: boolean; onChange?: (network: boolean) => void }) {
  const { dashboardKey } = useSession();
  const read = useAction(api.network.status);
  const setAccess = useAction(api.network.setAccess);
  const [view, setView] = useState<NetworkView | null>(null);
  /** Turning it on or off, and since when: the switch shows what was asked for until Perry is back on it. */
  const [wanted, setWanted] = useState<{ on: boolean; since: number } | null>(null);
  const [asking, setAsking] = useState(false);
  const [stuck, setStuck] = useState(false);
  /** Perry asked to restart to finish updating (RestartToFinish): asked again until he is back, up to date. */
  const [restartingAll, setRestartingAll] = useState(false);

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

  useEffect(() => {
    if (!restartingAll) return;
    let stopped = false;
    const timer = setInterval(() => {
      void refresh().then((next) => { if (!stopped && next && !next.supervisorBehind) setRestartingAll(false); });
    }, RESTART_POLL_MS);
    return () => { stopped = true; clearInterval(timer); };
  }, [restartingAll, refresh]);

  const change = async (on: boolean) => {
    setAsking(false);
    setStuck(false);
    try {
      const result = await setAccess({ key: dashboardKey, on });
      if (result.restarting) setWanted({ on, since: Date.now() });
      else await refresh();
      if (result.restartPerry) toast.info(`Saved. Perry ${on ? "opens to your network" : "goes back to this computer alone"} when he restarts.`);
    } catch (cause) {
      toast.error(errorText(cause));
    }
  };

  if (!view) return <div className="flex items-center gap-2 text-sm text-muted-foreground" data-network-access="loading"><Spinner />Checking who can reach Perry…</div>;
  const on = wanted ? wanted.on : view.network;
  return (
    <div className="grid gap-4" data-network-access={view.network ? "network" : "local"}>
      <div>
        <label className="flex cursor-pointer items-start justify-between gap-4">
          <span className="min-w-0">
            <span className="block text-sm font-medium">Let other devices reach Perry</span>
            <span className="mt-0.5 block text-sm text-pretty text-muted-foreground">
              {on ? "Phones and computers on your network or Tailscale can reach Perry. Each still needs its own key."
                : "Perry listens on this computer alone, so no phone or other computer can reach it."}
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
            Perry hasn&apos;t restarted by himself. On this computer, open the Perry app&apos;s menu and choose Restart Perry.
          </p>
        )}
        {view.supervisorBehind && !wanted && (
          <div className="mt-3" data-network-restart-to-finish>
            <RestartToFinish onAsked={() => setRestartingAll(true)}>
              {view.network !== view.wantsNetwork
                ? `Perry still listens ${view.network ? "on your network" : "on this computer alone"}. Restarting him finishes his update and has him listen ${view.wantsNetwork ? "on your network" : "on this computer alone"}.`
                : "Part of Perry still runs the version from before his update, so he can't move himself until he restarts."}
            </RestartToFinish>
          </div>
        )}
        {view.fromEnvironment && (
          <p className="mt-2 text-sm text-muted-foreground">PERRY_HOST is set where Perry is started from, so it can&apos;t be changed here.</p>
        )}
        {!compact && view.network && view.addresses.length > 0 && (
          <p className="mt-2 text-xs text-muted-foreground" data-network-addresses>Also at {view.addresses.join(", ")}</p>
        )}
      </div>
      {!compact && <RemoteAccess />}
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Let other devices reach Perry?</AlertDialogTitle>
            <AlertDialogDescription>
              Anyone on your network can reach Perry&apos;s page and try a key. On a local network what is sent isn&apos;t encrypted, so do this on one you trust, or use Tailscale. Perry restarts, which takes a few seconds.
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
  const read = useAction(api.network.remoteStatus);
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
          <p className="flex items-center gap-1.5 text-sm font-medium"><GlobeIcon className="size-4" />Reach Perry from anywhere</p>
          <p className="mt-0.5 text-sm text-pretty text-muted-foreground">
            {state?.url ? <>Perry is at <span className="font-mono text-xs" data-remote-url>{state.url}</span>, for devices signed in to your Tailscale network.</>
              : "An https address over your own Tailscale network, for your phone away from home. Perry itself stays on this computer."}
          </p>
          {state?.stale && <p className="mt-1 text-sm text-muted-foreground">{state.stale} no longer reaches Perry. Set it up again.</p>}
          {state && !state.installed && <p className="mt-1 text-sm text-muted-foreground">Needs Tailscale on this computer and your phone: <a className="link" href="https://tailscale.com/download" target="_blank" rel="noreferrer">tailscale.com/download</a>.</p>}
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
