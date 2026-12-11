/**
 * Updating Perry on his computer from this phone: one row in Settings, which checks, and updates when there is something
 * new. Perry does it all (convex/updates.ts): he waits for his current work, moves to the newest version of the channel
 * he follows, restarts, and says how it went. The phone only asks, and shows where he is.
 */
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BackendError, WriteOutcomeUnknownError } from "@/client/backend";
import { useAction, useMutation, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { UpdateView } from "@/convex/updates";
import { errorText } from "@/lib/format";
import { updateProblem } from "@/lib/update-text";
import { serverNow } from "~/perry/clock";
import type { Connection } from "~/perry/connection";
import { usePerry } from "~/perry/provider";
import { computerName } from "~/perry/server";
import { ListActionRow } from "~/t3/components/ui/ListActionRow";
import { Toast } from "~/t3/components/ui/Toast";
import { clearNote, currentNote, keepNote, updatingNow, useUpdateNote, type UpdateNote } from "./perry-note";

const CHECK = "Check for updates";
const UPDATE = "Update Perry";
/** How long the row says "Updated" before it is simply up to date. */
const JUST_MS = 10 * 60_000;
const RECENT_MS = 24 * 60 * 60_000;
/** Perry says an update waits or runs well within this of being asked for it. */
const TOLD_MS = 60_000;
/** And this long after reconnecting, what is shown is his again. */
const FRESH_MS = 10_000;
/** How often the note of an update is kept fresh while Perry is connected. */
const HEARD_MS = 60_000;

type Row = { label: typeof CHECK | typeof UPDATE; detail?: string; calls?: boolean; busy?: boolean; off?: boolean; footer?: string };

function rowOf(view: UpdateView | undefined, connection: Connection, note: UpdateNote | null, name: string, apart: string[], computers: number): Row {
  if (connection.status !== "online") {
    if (note && connection.status === "restarting") return { label: UPDATE, detail: "Restarting…", busy: true };
    if (updatingNow(note) && (connection.status === "connecting" || connection.status === "offline")) return { label: UPDATE, detail: "Installing…", busy: true };
    // One that only waited may not have begun: that is an outage like any other.
    if (note && !note.waiting && connection.status === "offline" && (connection.cause === "server" || connection.cause === "tailscale")) {
      return { label: UPDATE, detail: "No answer", off: true, footer: `${name} hasn't answered since the update began. Check that it's on.` };
    }
    return { label: view?.behind ? UPDATE : CHECK, off: true };
  }
  if (!view) return { label: CHECK, off: true };
  switch (view.state) {
    case "updating": return { label: UPDATE, detail: "Installing…", busy: true };
    case "waiting": return { label: UPDATE, detail: "After current work", busy: true };
    case "downloading": return { label: UPDATE, detail: "Downloading…", busy: true };
  }
  if (view.problem) return { label: CHECK, detail: view.behind ? "Can't update" : "Couldn't check", footer: updateProblem(view.problem) };
  const { last } = view;
  if (view.behind) {
    if (!view.supervised) return { label: CHECK, detail: "New version", footer: `To update, choose Update Perry in the Perry app's menu on ${name}.` };
    // A failure that doesn't say of which version is this one's only while it is recent.
    return last && !last.ok && (last.to ? last.to === view.latest?.sha : serverNow() - last.at < RECENT_MS) ? { label: UPDATE, detail: "Didn't install" } : { label: UPDATE, detail: "New version", calls: true };
  }
  // Which of them is behind isn't known here: this one last looked hours ago, perhaps.
  if (apart.length) return { label: CHECK, detail: "Not syncing", footer: `${apart.join(" and ")} ${apart.length > 1 ? "have" : "has"} another version of Perry. Update ${computers > 2 ? "all your computers" : "both"} to sync again.` };
  return { label: CHECK, detail: last?.ok && serverNow() - last.at < JUST_MS ? "Updated" : view.checkedAt ? "Up to date" : undefined };
}

/** Why a tap did nothing, in a sentence. */
function refusal(cause: unknown, name: string): string {
  // A Perry from before phones could: the next one can.
  if (cause instanceof BackendError && cause.status === 403) return `Update Perry on ${name} this once. After that, you can do it here.`;
  return cause instanceof BackendError && cause.status === 400 ? errorText(cause) : "Perry didn't answer. Try again.";
}

const nameOf = (connection: Connection, name: string) => connection.status === "online" && connection.version.name || name || "your computer";

/** The row in front says how the update went: no notice over it. */
let rowInFront = false;
const inFront = () => { rowInFront = true; return () => { rowInFront = false; }; };

/** Settings' row, and the line under its section. With more than one computer, the row says which one it updates. */
export function usePerryUpdate() {
  const { connection, session } = usePerry();
  const { key, serverId, name: pairedName } = session!.server;
  const view = useOptionalQuery(api.updates.status, { key }, { missingOk: true }).value;
  const computers = useOptionalQuery(api.sync.status, { key }, { missingOk: true }).value?.devices ?? [];
  const apart = computers.filter((computer) => computer.otherVersion).map((computer) => computerName(computer.name));
  const look = useAction(api.updates.check);
  const update = useMutation(api.updates.update);
  const note = useUpdateNote(serverId);
  const [tapped, setTapped] = useState(false);
  const [error, setError] = useState({ text: "", stood: "" });
  useFocusEffect(inFront);
  // One begun elsewhere restarts Perry just the same.
  const begun = connection.status === "online" && view?.state === "updating" && !note;
  const before = view?.last?.id;
  // What a tap was told goes once Perry stands elsewhere.
  const stands = [view?.state, view?.behind, view?.checkedAt, before].join();
  useEffect(() => { if (begun) keepNote({ serverId, at: Date.now(), before, seen: true }); }, [begun, serverId, before]);
  const name = nameOf(connection, pairedName);
  const { label, detail: stand, calls, busy, off, footer } = rowOf(view, connection, note, name, apart, computers.length);
  const told = error.stood === stands && error.text;
  // A check that failed says nothing of where Perry stands.
  const detail = told && label === CHECK && !busy ? undefined : stand;
  const press = useCallback(async () => {
    setTapped(true);
    setError({ text: "", stood: "" });
    try {
      if (label === CHECK) await look({ key });
      else {
        const { waitingFor } = await update({ key });
        keepNote({ serverId, at: Date.now(), before, mine: true, waiting: Boolean(waitingFor) });
      }
    } catch (cause) {
      // Only the answer may be lost: if Perry did hear, this phone still says how it went.
      if (label === UPDATE && cause instanceof WriteOutcomeUnknownError) keepNote({ serverId, at: Date.now(), before, mine: true, waiting: true });
      setError({ text: refusal(cause, name), stood: stands });
    } finally {
      setTapped(false);
    }
  }, [label, look, update, key, serverId, before, name, stands]);
  return {
    footer: busy ? undefined : told || footer,
    row: <ListActionRow testID="settings-update-perry" icon="arrow.down.circle" label={label} description={computers.length > 1 ? name : undefined} detail={detail} detailCalls={calls} loading={busy || tapped} disabled={off}
      accessibilityLabel={[label, `Perry on ${name}`, detail].filter(Boolean).join(", ")} onPress={() => void press()} />,
  };
}

/** While an update is under way, wherever the app is: keeps the note of it true, and says how one asked for on this phone went. */
export function PerryUpdateWatch() {
  const { connection, session } = usePerry();
  const { key, serverId, name: pairedName } = session!.server;
  const insets = useSafeAreaInsets();
  const note = useUpdateNote(serverId);
  const view = useOptionalQuery(api.updates.status, note ? { key } : "skip", { missingOk: true }).value;
  const [said, setSaid] = useState<{ ok: boolean; name: string } | null>(null);
  const name = nameOf(connection, pairedName);
  useEffect(() => {
    const kept = currentNote();
    // He is back, as a Perry that needs a newer app: the app's own update is what is left.
    if (kept && connection.status === "outdated" && connection.update === "app") { clearNote(); return; }
    if (connection.status !== "online" || !view || !kept) return;
    if (view.state === "waiting" || view.state === "updating") {
      keepNote({ ...kept, at: Date.now(), waiting: view.state === "waiting", seen: true });
      // A long download changes nothing to hear of. Not after the phone slept: what it last heard is old by then.
      const timer = setInterval(() => {
        const held = currentNote();
        if (held && Date.now() - held.at < 2 * HEARD_MS) keepNote({ ...held, at: Date.now() });
      }, HEARD_MS);
      return () => clearInterval(timer);
    }
    const ended = view.last && view.last.id !== kept.before ? view.last : null;
    // An answer from before the tap, or an update Perry let go of.
    if (!ended && !kept.seen) {
      // He may never have heard of it: then nothing else comes to end the note. Just reconnected, his answer is on its way.
      const timer = setTimeout(() => { if (!currentNote()?.seen) clearNote(); }, Math.max(kept.at + TOLD_MS - Date.now(), FRESH_MS));
      return () => clearTimeout(timer);
    }
    clearNote();
    // Also takes away what was said of the one before.
    if (ended) setSaid(kept.mine && !rowInFront ? { ok: ended.ok, name } : null);
  }, [connection, view, name]);
  if (!said) return null;
  return (
    <View testID="perry-updated" collapsable={false} pointerEvents="box-none" className="absolute z-[100]" style={{ bottom: insets.bottom + 84, left: 20, right: 20 }}>
      <Toast message={said.ok ? `Perry on ${said.name} is up to date.` : `The update on ${said.name} couldn't be installed.`} tone={said.ok ? "success" : "warning"}
        dismissMode="button" onDismiss={() => setSaid(null)} opaque />
    </View>
  );
}
