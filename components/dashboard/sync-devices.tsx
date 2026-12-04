"use client";

import { PlusIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useAction, useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { SyncDeviceView, SyncView } from "@/convex/sync";
import { errorText, useNow } from "@/lib/format";
import { useSession } from "@/lib/session";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ActionButton, CopyButton, List, ListSkeleton, RelativeTime, Section, StatusBadge, type Tone } from "./common";

const PLATFORMS: Record<string, string> = { win32: "Windows", darwin: "macOS", linux: "Linux" };

/**
 * Settings → Computers → Sync (convex/sync.ts, server/sync/engine.ts): Perry on
 * two or more of the owner's computers, each with the whole of it, kept the same
 * both ways. One computer shows a code; the other pastes it and takes that
 * computer's data (its own is backed up first). Then each lists the others, how
 * they are connected, and which one is main.
 */
export function SyncDevices() {
  const { dashboardKey } = useSession();
  const view = useQuery(api.sync.status, { key: dashboardKey });
  if (view === undefined) return <Section title="Sync"><ListSkeleton rows={1} /></Section>;
  return (
    <Section title="Sync" tip="Each computer keeps all of Perry and works on its own; changes go both ways whenever they can reach each other.">
      {view.notice && (
        <p className="mb-3 flex items-start gap-1.5 text-sm text-muted-foreground" role="status">
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" />{view.notice}
        </p>
      )}
      {view.enabled ? <Synced view={view} /> : <NotSynced view={view} />}
    </Section>
  );
}

function NotSynced({ view }: { view: SyncView }) {
  const [joining, setJoining] = useState(false);
  return (
    <div className="grid gap-4">
      <p className="text-sm text-pretty text-muted-foreground">
        Use Perry on another computer too, with the same chats, memory, notes, to-dos and files, and have Perry work on either one.
        Both computers need to be on the same network, or on Tailscale.
      </p>
      <div className="flex flex-wrap gap-2">
        <PairButton view={view} label="Show a code for another computer" />
        {!joining && <Button variant="outline" onClick={() => setJoining(true)}>Join with a code</Button>}
      </div>
      {joining && <JoinForm onDone={() => setJoining(false)} />}
    </div>
  );
}

function PairButton({ view, label }: { view: SyncView; label: string }) {
  const { dashboardKey } = useSession();
  const pair = useMutation(api.sync.pair);
  const cancel = useMutation(api.sync.cancelPairing);
  const [code, setCode] = useState<{ code: string; expiresAt: number } | null>(null);
  const [making, setMaking] = useState(false);
  const now = useNow(1000);
  // Used: the code is gone from this computer, and the other one is on the list. Only once this code was seen
  // open here, since the answer to "make a code" can arrive before the status that shows it.
  const seen = useRef(false);
  useEffect(() => {
    if (!code) { seen.current = false; return; }
    if (view.pairing?.expiresAt === code.expiresAt) seen.current = true;
    else if (!view.pairing && seen.current) setCode(null);
  }, [code, view.pairing]);

  if (view.loopbackOnly) {
    return (
      <p className="flex items-start gap-1.5 text-sm text-muted-foreground">
        <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" />
        Perry listens on this computer alone, so no other computer can reach it to sync. To let them in, put PERRY_HOST=0.0.0.0 in Perry's .env.local, then run perry stop and perry start.
      </p>
    );
  }
  if (!code) {
    return (
      <Button variant="outline" disabled={making} onClick={() => {
        setMaking(true);
        pair({ key: dashboardKey }).then(setCode, (cause) => toast.error(errorText(cause))).finally(() => setMaking(false));
      }}><PlusIcon />{label}</Button>
    );
  }
  const left = Math.max(0, code.expiresAt - now);
  return (
    <div className="w-full border-l-2 border-primary/60 pl-4" aria-live="polite">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-medium">Sync code</p>
        <p className="nums text-sm text-muted-foreground">
          {left > 0 ? `Works once, for ${Math.floor(left / 60_000)}:${String(Math.floor(left / 1000) % 60).padStart(2, "0")} more` : "Expired: make a new one"}
        </p>
      </div>
      <div className="mt-2 flex items-start gap-2">
        <Textarea readOnly value={code.code} rows={3} className="font-mono text-xs break-all" aria-label="Sync code" data-sync-code onFocus={(event) => event.currentTarget.select()} />
        <CopyButton value={code.code} label="Copy sync code" />
      </div>
      <p className="mt-2 text-xs text-pretty text-muted-foreground">
        On the other computer, open Perry's dashboard, go to Settings → Computers and choose Join with a code.
        {view.addresses.length ? ` It reaches this one at ${view.addresses.map((address) => address.address).join(" or ")}.` : " No network address was found here: connect this computer to your network or Tailscale."}
        {" "}What the two say to each other is encrypted, on any network.
      </p>
      <Button variant="ghost" size="sm" className="mt-2" onClick={() => { setCode(null); void cancel({ key: dashboardKey }).catch(() => {}); }}>{left > 0 ? "Cancel" : "Close"}</Button>
    </div>
  );
}

function JoinForm({ onDone }: { onDone: () => void }) {
  const { dashboardKey } = useSession();
  const join = useAction(api.sync.join);
  const [code, setCode] = useState("");
  return (
    <form className="grid gap-2" onSubmit={(event) => event.preventDefault()}>
      <label className="text-sm font-medium" htmlFor="sync-code">Code from the other computer</label>
      <Textarea id="sync-code" value={code} onChange={(event) => setCode(event.target.value)} rows={3} className="font-mono text-xs break-all" placeholder="perry-sync-…" spellCheck={false} autoComplete="off" data-sync-join />
      <div className="flex flex-wrap gap-2">
        <ActionButton disabled={!code.trim().startsWith("perry-sync-")} action={() => join({ key: dashboardKey, code: code.trim() }).then(() => onDone())}
          success="Joined. This computer is catching up now."
          confirm={{
            title: "Replace this computer's Perry with the other one's?",
            body: "This computer takes the other computer's chats, memory, notes, to-dos, settings and saved logins, and then keeps them in step with it. What Perry had here is backed up first, in ~/.perry/sync-backups, and is not merged in.",
            label: "Join and replace",
          }}>
          Join
        </ActionButton>
        <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

function Synced({ view }: { view: SyncView }) {
  const { dashboardKey } = useSession();
  const setTakeover = useMutation(api.sync.setTakeover);
  const leave = useAction(api.sync.leave);
  const main = view.devices.find((device) => device.main);
  return (
    <div className="grid gap-4">
      <List label="Synced computers">
        {view.devices.map((device) => <DeviceRow key={device.device} device={device} />)}
      </List>
      {view.devices.length < 2 && <p className="text-sm text-muted-foreground">Waiting for the other computer to finish joining…</p>}
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <label className="text-sm font-medium" htmlFor="sync-takeover">Take over while the main computer is off</label>
          <p className="mt-0.5 text-sm text-pretty text-muted-foreground">
            {main ? `${main.name} runs schedules, reminders, Telegram and checks. ` : "The main computer runs schedules, reminders, Telegram and checks. "}
            With this on, another computer does them after two minutes without hearing from it. If the two are both on but cannot reach each other, both may do them until they reconnect.
          </p>
        </div>
        <Switch id="sync-takeover" checked={view.takeover} onCheckedChange={(checked) => void setTakeover({ key: dashboardKey, takeover: checked }).catch((cause) => toast.error(errorText(cause)))} />
      </div>
      <div className="flex flex-wrap gap-2">
        <PairButton view={view} label="Add another computer" />
        <ActionButton variant="ghost" className="text-muted-foreground hover:text-destructive" action={() => leave({ key: dashboardKey })} success="This computer no longer syncs. It keeps its copy."
          confirm={{ title: "Stop syncing this computer?", body: "It keeps everything it has now and works on its own from here on. The other computers stop sending it changes.", label: "Stop syncing" }}>
          Stop syncing this computer
        </ActionButton>
      </div>
    </div>
  );
}

const LINK_STATE: Record<NonNullable<SyncDeviceView["link"]>["state"], { tone: Tone; label: string }> = {
  connecting: { tone: "info", label: "Connecting" },
  ok: { tone: "success", label: "In sync" },
  "catching-up": { tone: "info", label: "Catching up" },
  offline: { tone: "neutral", label: "Not reachable" },
  version: { tone: "warning", label: "Update Perry" },
  clock: { tone: "warning", label: "Clocks apart" },
  removed: { tone: "danger", label: "Removed" },
  error: { tone: "warning", label: "Problem" },
};

function DeviceRow({ device }: { device: SyncDeviceView }) {
  const { dashboardKey } = useSession();
  const setPrimary = useMutation(api.sync.setPrimary);
  const remove = useAction(api.sync.remove);
  const setAddress = useAction(api.sync.setAddress);
  const [editing, setEditing] = useState(false);
  const [address, setAddressText] = useState(device.link?.url ?? "");
  const state = device.here ? null : device.link ? LINK_STATE[device.link.state] : { tone: "neutral" as Tone, label: "Through another computer" };
  return (
    <li className="flex flex-col gap-3 py-4 sm:flex-row sm:items-start" data-sync-device={device.name}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-medium">{device.name}</h3>
          {device.here && <span className="text-xs text-muted-foreground">This computer</span>}
          {device.main && <StatusBadge tone="info">Main</StatusBadge>}
          {device.actingMain && !device.main && <StatusBadge tone="warning">Standing in as main</StatusBadge>}
          {state && <StatusBadge tone={state.tone} pulse={device.link?.state === "catching-up"}>{state.label}</StatusBadge>}
        </div>
        <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-sm text-muted-foreground">
          {device.platform && <span>{PLATFORMS[device.platform] ?? device.platform}</span>}
          {!device.here && device.link?.url && <span className="font-mono text-xs leading-5">{device.link.url}</span>}
          {!device.here && device.link?.syncedAt ? <span>Synced <RelativeTime at={device.link.syncedAt} /></span> : !device.here && device.seenAt ? <span>Seen <RelativeTime at={device.seenAt} /></span> : null}
        </p>
        {device.link?.detail && device.link.state !== "ok" && <p className="mt-1 text-sm text-pretty text-muted-foreground">{device.link.detail}</p>}
        {editing && (
          <form className="mt-2 flex flex-wrap gap-2" onSubmit={(event) => { event.preventDefault(); void setAddress({ key: dashboardKey, device: device.device, url: address }).then(() => { setEditing(false); toast.success(`Connecting to ${device.name} at ${address}.`); }, (cause) => toast.error(errorText(cause))); }}>
            <Input value={address} onChange={(event) => setAddressText(event.target.value)} placeholder="100.64.0.5:7377" className="max-w-xs font-mono text-sm" aria-label={`${device.name}'s address`} />
            <Button type="submit" size="sm">Save</Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)}>Cancel</Button>
          </form>
        )}
      </div>
      {!device.here && (
        <div className="flex shrink-0 flex-wrap gap-1">
          {!device.main && <ActionButton variant="ghost" size="sm" action={() => setPrimary({ key: dashboardKey, device: device.device })} success={`${device.name} is the main computer now.`}>Make main</ActionButton>}
          {device.link?.dials && !editing && <Button variant="ghost" size="sm" onClick={() => setEditing(true)}><RefreshCwIcon />Address</Button>}
          <ActionButton variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive" action={() => remove({ key: dashboardKey, device: device.device })} success={`${device.name} no longer syncs with this computer.`}
            confirm={{ title: `Remove ${device.name}?`, body: "It stops getting changes from here and keeps the copy it has. To sync it again, it joins with a new code.", label: "Remove" }}>
            Remove
          </ActionButton>
        </div>
      )}
      {device.here && !device.main && <ActionButton variant="ghost" size="sm" className="shrink-0" action={() => setPrimary({ key: dashboardKey, device: device.device })} success="This computer is the main one now.">Make main</ActionButton>}
    </li>
  );
}
