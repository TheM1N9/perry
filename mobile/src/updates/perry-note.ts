/**
 * That Perry's own update was under way when this phone last heard from him (perry.tsx), kept so that the restart in the
 * middle of it is shown as that, also when the app was closed meanwhile.
 */
import { useSyncExternalStore } from "react";
import { clearKept, readKeptNow, writeKept } from "~/chats/kept";
import type { Connection } from "~/perry/connection";

/** `before` is the update that had ended last when this one was asked for; `mine` when it was asked for on this phone, which then says how it went; `waiting` while it waits for Perry's current work, and nothing has been stopped yet; `seen` once Perry said it waits or runs. */
export type UpdateNote = { serverId: string; at: number; before?: string; mine?: boolean; waiting?: boolean; seen?: boolean };

const KEPT = "perry-update";
/** An update that takes longer than this went wrong: the dashboard is built anew in the middle of it, on a slow computer too. */
const UPDATE_MS = 15 * 60_000;

let note = readKeptNow<UpdateNote>(KEPT);
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

export function keepNote(next: UpdateNote) { note = next; writeKept(KEPT, next); changed(); }
export function clearNote() { if (!note) return; note = null; clearKept(KEPT); changed(); }
export const currentNote = () => note;
export function useUpdateNote(serverId: string): UpdateNote | null {
  const current = useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, currentNote, currentNote);
  return current?.serverId === serverId ? current : null;
}

export const updatingNow = (from: UpdateNote | null) => Boolean(from && !from.waiting && Math.abs(Date.now() - from.at) < UPDATE_MS);

/** Out of reach in the middle of his update, Perry is restarting, for longer than another restart takes. */
export const duringUpdate = (connection: Connection, serverId: string): Connection =>
  connection.status === "offline" && (connection.cause === "server" || connection.cause === "tailscale") && note?.serverId === serverId && updatingNow(note)
    ? { status: "restarting" } : connection;
