"use client";

import { useSyncExternalStore } from "react";
import { toast, type ExternalToast } from "sonner";
import type { BackendClient } from "@/client/backend";
import { errorText } from "@/lib/format";

/*
 * Undo over confirm, as Gmail, Slack and T3 Code do it: a chat, project, note or meeting removed here, or a Board card
 * accepted or dropped (holdWithUndo), goes from view at once with an Undo, and is removed on Perry's server only once the Undo has run out. Undo puts it back as
 * it was, since nothing was removed yet. A tab closed in the meantime still removes it (a keepalive request on
 * pagehide), so what the owner removed never comes back by surprise. ⌘Z / Ctrl+Z undoes the newest one.
 */

/** How long Undo is offered: long enough to see it, short enough that removal still feels done. */
export const UNDO_MS = 6_000;

/** On the Board's cards a toast comes up at the foot, clear of the toolbar and the quick look; elsewhere, where the app's do. */
export const toastPlace = () => document.querySelector("[data-board] > main:not([data-pane])") ? { position: "bottom-center" as const } : {};

/** A mutation and its arguments, sent once the Undo has run out, or on pagehide. */
export type HeldCall = { path: string; args: Record<string, unknown>; /** Goes along with another: refused, it is no failure of the whole. */ extra?: boolean };
type Pending = {
  id: string;
  calls: HeldCall[];
  /** The ids lists leave out meanwhile. */
  hides: string[];
  timer: number;
  undo?: () => void;
  failed?: (message: string) => void;
};

/** What is waiting to be removed, by id: entries leave on removal or Undo, so it never outgrows a few toasts. */
const pending = new Map<string, Pending>();
/** Sent to the server and not yet answered: still hidden, so the row does not flash back before the list refetches. */
const committing = new Set<Pending>();
let hiddenIds: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function changed() {
  hiddenIds = new Set([...pending.values(), ...committing].flatMap((item) => item.hides));
  for (const listener of listeners) listener();
  if (pending.size) window.addEventListener("pagehide", flush);
  else window.removeEventListener("pagehide", flush);
}

/** The tab is going: what waits is removed now, with requests that outlive the page. */
function flush() {
  for (const item of pending.values()) {
    window.clearTimeout(item.timer);
    for (const call of item.calls) void fetch("/api/backend/call", {
      method: "POST", keepalive: true, credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: call.path, args: call.args }),
    }).catch(() => { /* the page is gone; the server either got it or the item stays, as if never removed */ });
  }
  pending.clear();
  changed();
}

/**
 * Remove something with Undo: it is hidden at once (lists read useRemoving), the toast says `message` with Undo,
 * and `path` runs after UNDO_MS. If the server refuses then, it comes back, with what went wrong.
 */
export function removeWithUndo(client: BackendClient, { path, args, ...options }: HeldCall & {
  id: string;
  message: string;
  /** After Undo, beyond showing it again: going back to it, say. */
  onUndo?: () => void;
  /** Refused by the server once the Undo ran out (still running, say); it is shown again either way. */
  onFailed?: (message: string) => void;
}) {
  holdWithUndo(client, { ...options, calls: [{ path, args }], failed: "Couldn't remove it" });
}

/** The same for any decision that can wait out its Undo: every call in `calls` runs after UNDO_MS, `hides` gone meanwhile. */
export function holdWithUndo(client: BackendClient, options: {
  id: string;
  hides?: string[];
  calls: HeldCall[];
  message: string;
  /** What the error says first, if the server refuses. */
  failed: string;
  position?: ExternalToast["position"];
  onUndo?: () => void;
  onFailed?: (message: string) => void;
}) {
  const { id } = options;
  const existing = pending.get(id);
  if (existing) window.clearTimeout(existing.timer);
  const commit = () => {
    if (pending.get(id) !== item) return;
    pending.delete(id);
    committing.add(item);
    changed();
    toast.dismiss(`undo:${id}`);
    void Promise.allSettled(item.calls.map((call) => client.mutation(call.path as never, call.args as never))).then((results) => {
      committing.delete(item);
      changed();
      const refused = results.find((result, index): result is PromiseRejectedResult => result.status === "rejected" && !item.calls[index].extra);
      if (!refused) return;
      const message = errorText(refused.reason);
      toast.error(`${options.failed}: ${message}`, { position: options.position });
      options.onFailed?.(message);
    });
  };
  const item: Pending = { id, calls: options.calls, hides: options.hides ?? [id], timer: window.setTimeout(commit, UNDO_MS), undo: options.onUndo };
  pending.set(id, item);
  changed();
  toast(options.message, {
    id: `undo:${id}`,
    duration: UNDO_MS,
    position: options.position,
    action: { label: "Undo", onClick: () => undoRemove(id) },
  });
}

/** Put it back, while its Undo lasts. False once it is gone for good. */
export function undoRemove(id: string): boolean {
  const item = pending.get(id);
  if (!item) return false;
  window.clearTimeout(item.timer);
  pending.delete(id);
  toast.dismiss(`undo:${id}`);
  changed();
  item.undo?.();
  return true;
}

/** The newest removal still undoable, for ⌘Z. */
export function undoLatest(): boolean {
  const last = [...pending.keys()].at(-1);
  return last ? undoRemove(last) : false;
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const read = () => hiddenIds;
const none: ReadonlySet<string> = new Set();
/** The ids being removed, to leave out of a list until their Undo runs out (or brings them back). */
export function useRemoving(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, read, () => none);
}
