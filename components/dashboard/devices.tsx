"use client";

import { useSearchParams } from "next/navigation";
import { CheckIcon, PlusIcon, SmartphoneIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { useAction, useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { DeviceView, PairStart } from "@/convex/devices";
import { errorText, useNow } from "@/lib/format";
import { useSession } from "@/lib/session";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ActionButton, CodeDisplay, CopyButton, List, ListSkeleton, RelativeTime, Section, StatusBadge } from "./common";
import { NetworkAccess } from "./network-access";

const PLATFORMS: Record<string, string> = { ios: "iPhone", android: "Android", win32: "Windows", darwin: "macOS", linux: "Linux" };
const VIA: Record<PairStart["urls"][number]["via"], string> = { "tailscale-https": "Tailscale, HTTPS", tailscale: "Tailscale", lan: "Local network" };
/** A device that checked in within this long shows as connected. */
const ONLINE_MS = 5 * 60_000;

/**
 * Settings → Devices: the phones and desktop apps paired with Perry
 * (convex/devices.ts), to rename or remove, and "Pair a phone or computer",
 * which shows a one-time code as a QR code for the app to scan, or to type.
 * Removing one takes its key and its dashboard sessions away at once.
 */
export function Devices() {
  const { dashboardKey } = useSession();
  const view = useQuery(api.devices.list, { key: dashboardKey });
  const start = useAction(api.devices.pairStart);
  const cancel = useMutation(api.devices.cancelPairing);
  /** The code just made, and how far this browser's clock is from Perry's (E22). */
  const [pairing, setPairing] = useState<(PairStart & { skew: number }) | null>(null);
  const [making, setMaking] = useState(false);
  const pairedBefore = useRef<number | null>(null);

  // Used (or cancelled): the code is gone from the server, and a new device is on the list.
  const open = view?.pairing ?? null;
  const count = view?.devices.length ?? 0;
  useEffect(() => {
    if (!pairing || !view || open) return;
    if (pairedBefore.current !== null && count > pairedBefore.current) toast.success(`${view.devices[0]?.name ?? "The device"} is paired.`);
    setPairing(null);
  }, [pairing, open, count, view]);

  const pair = async () => {
    setMaking(true);
    try {
      pairedBefore.current = count;
      // One code for either: the phone scans it, a computer types it.
      const made = await start({ key: dashboardKey });
      setPairing({ ...made, skew: typeof made.now === "number" ? made.now - Date.now() : 0 });
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setMaking(false);
    }
  };

  // "Pair a phone or computer" from ⌘K (/settings/devices?pair=1) starts a code at once; the address is left clean.
  const params = useSearchParams();
  const asked = params?.get("pair") === "1";
  const started = useRef(false);
  useEffect(() => {
    if (!asked || !view || started.current) return;
    started.current = true;
    window.history.replaceState(window.history.state, "", window.location.pathname);
    if (!pairing) void pair();
    // pair() reads the latest count itself; only the ask and the first load matter here.
  }, [asked, view]);

  return (
    <Section title="Devices" icon={<SmartphoneIcon />} tip="Phones and computers with the Perry app. Each has a key of its own, which can do everything but pair or remove devices, change keys, logins and connections, sync or update Perry."
      actions={!pairing && view ? <Button variant="outline" disabled={making} onClick={() => void pair()}><PlusIcon />Pair a phone or computer</Button> : undefined}>
      {view === undefined ? <ListSkeleton rows={1} /> : (
        <>
          {pairing && <PairingPanel pairing={pairing} closed={open?.closed === true} onClose={() => { setPairing(null); void cancel({ key: dashboardKey }).catch(() => {}); }} onAgain={() => void pair()} />}
          {view.devices.length > 0 ? (
            <List label="Paired devices" className={pairing ? "mt-6" : undefined}>
              {view.devices.map((device) => <DeviceRow key={device.id} device={device} />)}
            </List>
          ) : !pairing && <p className="text-sm text-muted-foreground">No phone or computer is paired yet.</p>}
        </>
      )}
      <div className="mt-6 border-t pt-6" id="reach">
        <NetworkAccess />
      </div>
    </Section>
  );
}

/**
 * The code just made: as a QR code for a phone, as text to type, and as a link to paste into the desktop app on
 * another computer. The QR shows only once one of Perry's addresses has answered (E3). When the code stops
 * working, after its time or 10 wrong tries, it says which, once, out loud too, and New code is the big button
 * where the code was (E2).
 */
function PairingPanel({ pairing, closed, onClose, onAgain }: { pairing: PairStart & { skew: number }; closed: boolean; onClose: () => void; onAgain: () => void }) {
  const now = useNow(1000) + pairing.skew;
  const left = closed ? 0 : Math.max(0, pairing.expiresAt - now);
  const state = closed ? "closed" : left > 0 ? "open" : "expired";
  const httpsOnly = pairing.urls.every((url) => url.via === "tailscale-https");
  // An older server does not say which answered; then a QR it made is shown, as before.
  const answered = pairing.answered ?? (pairing.qrImage ? pairing.urls.map((url) => url.url) : []);
  const reachable = answered.length > 0;
  const ended = state !== "open";
  // Said once as it changes, never each second of the countdown.
  const said = state === "closed" ? "This code closed after 10 wrong tries. Make a new one." : state === "expired" ? "This code expired. Make a new one." : "";
  return (
    <div className="border-l-2 border-primary/60 pl-4" data-device-pairing={state} data-pairing-reachable={reachable}>
      <p className="sr-only" aria-live="polite" data-pairing-said>{said}</p>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-medium">{ended ? (state === "closed" ? "Code closed" : "Code expired") : reachable ? "Scan with the Perry app" : "Type the code in the Perry app"}</p>
        <p className={`nums text-sm ${ended ? "text-warning" : "text-muted-foreground"}`} aria-hidden={!ended || undefined}>
          {state === "closed" ? "Closed after 10 wrong tries" : state === "expired" ? "Expired" : `Works once, for ${Math.floor(left / 60_000)}:${String(Math.floor(left / 1000) % 60).padStart(2, "0")} more`}
        </p>
      </div>
      {ended ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button onClick={onAgain} data-pairing-new>New code</Button>
          <Button variant="ghost" onClick={onClose}>Close</Button>
        </div>
      ) : pairing.qrImage && reachable ? (
        // A data URL made on the server (convex/devices.ts); next/image adds nothing for it.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={pairing.qrImage} alt="Pairing QR code" width={240} height={240} className="mt-3 rounded-lg bg-white p-1" data-pairing-qr />
      ) : (
        <div className="mt-3 flex items-start gap-1.5 text-sm text-muted-foreground" data-pairing-unreachable>
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" />
          <div className="grid gap-2">
            <p>
              {pairing.urls.length
                ? "None of Perry's addresses answered just now, so there's no QR code yet. Check that Perry can be reached below, then check again."
                : <>A phone can&apos;t reach Perry yet: it listens on this computer alone, and Tailscale isn&apos;t serving it. Set up “Reach Perry from anywhere” below (recommended), or turn on “Let other devices reach Perry”, then make a new code.</>}
            </p>
            <div><Button size="sm" variant="outline" onClick={onAgain}>Check again</Button></div>
          </div>
        </div>
      )}
      <p className="mt-4 text-sm font-medium">{reachable && !ended ? "Or type the code" : "The code"}{pairing.urls[0] ? " and address" : ""}</p>
      <CodeDisplay className={ended ? "mt-2 line-through opacity-50" : "mt-2"} data-pairing-code aria-label={ended ? `Code ${pairing.code}, no longer works` : undefined}>{pairing.code}</CodeDisplay>
      {pairing.urls.length > 0 && (
        <ul className="mt-3 grid gap-1 text-sm" aria-label="Where the app finds Perry">
          {pairing.urls.map((url) => (
            <li key={url.url} className="flex flex-wrap items-baseline gap-x-2" data-pairing-url={answered.includes(url.url) ? "answered" : "silent"}>
              <span className="font-mono text-xs">{url.url}</span>
              <span className="text-xs text-muted-foreground">{VIA[url.via]}</span>
              {pairing.answered && (answered.includes(url.url)
                ? <span className="inline-flex items-center gap-0.5 text-xs text-success"><CheckIcon aria-hidden className="size-3" />Answers</span>
                : <span className="text-xs text-warning">No answer</span>)}
            </li>
          ))}
        </ul>
      )}
      {pairing.qr && !ended && (
        <p className="mt-3 flex flex-wrap items-center gap-x-1 text-xs text-pretty text-muted-foreground">
          Pairing the desktop app on another computer? Paste this link there as Perry&apos;s address.
          <CopyButton value={pairing.qr} label="Copy pairing link" size="icon-xs" />
        </p>
      )}
      {pairing.urls.length > 0 && !httpsOnly && !ended && (
        <p className="mt-3 text-xs text-pretty text-muted-foreground">
          On a local network what the app sends isn&apos;t encrypted on the way: pair over one you trust, or use Tailscale.
        </p>
      )}
      {!ended && (
        <div className="mt-4 flex gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
        </div>
      )}
    </div>
  );
}

function DeviceRow({ device }: { device: DeviceView }) {
  const { dashboardKey } = useSession();
  const rename = useMutation(api.devices.rename);
  const remove = useMutation(api.devices.remove);
  const now = useNow(30_000);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(device.name);
  const [saving, setSaving] = useState(false);
  const online = device.lastSeenAt !== undefined && now - device.lastSeenAt < ONLINE_MS;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || name.trim() === device.name) { setEditing(false); return; }
    setSaving(true);
    try {
      await rename({ key: dashboardKey, id: device.id, name });
      setEditing(false);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <li className="flex flex-wrap items-center gap-3 py-3" data-device={device.name}>
      <div className="min-w-0 flex-1">
        {editing ? (
          <form className="flex gap-2" onSubmit={(event) => void save(event)}>
            <Input aria-label="Device name" value={name} maxLength={80} autoFocus onChange={(event) => setName(event.target.value)} className="max-w-xs" />
            <Button type="submit" size="sm" disabled={saving}>Save</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => { setName(device.name); setEditing(false); }}>Cancel</Button>
          </form>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate font-medium">{device.name}</span>
            <span className="text-xs text-muted-foreground">{device.kind === "phone" ? "Phone" : "Computer"}</span>
            {device.you && <StatusBadge>This device</StatusBadge>}
            {online && <StatusBadge tone="success">Connected</StatusBadge>}
          </div>
        )}
        <p className="mt-0.5 flex flex-wrap gap-x-3 text-sm text-muted-foreground">
          {device.platform && <span>{PLATFORMS[device.platform] ?? device.platform}</span>}
          {device.appVersion && <span>App {device.appVersion}</span>}
          {device.lastSeenAt ? <span>Seen <RelativeTime at={device.lastSeenAt} /></span> : <span>Paired <RelativeTime at={device.pairedAt} /></span>}
        </p>
      </div>
      {!editing && (
        <div className="flex shrink-0 gap-1">
          <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setEditing(true)}>Rename</Button>
          <ActionButton variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive" action={() => remove({ key: dashboardKey, id: device.id })} success={`${device.name} is removed; its key no longer works.`}
            confirm={{ title: `Remove ${device.name}?`, body: "Its key and its notifications stop working at once, and the app goes back to pairing. To use it again, pair it again.", label: "Remove" }}>
            Remove
          </ActionButton>
        </div>
      )}
    </li>
  );
}
