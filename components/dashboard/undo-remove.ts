"use client";

import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import type { BackendClient } from "@/client/backend";
import { errorText } from "@/lib/format";

/*
 * Undo over confirm, as Gmail, Slack and T3 Code do it: a chat, project, note or meeting removed here goes from
 * view at once with an Undo, and is removed on Perry's server only once the Undo has run out. Undo puts it back as
 * it was, since nothing was removed yet. A tab closed in the meantime still removes it (a keepalive request on
 * pagehide), so what the owner removed never comes back by surprise. ⌘Z / Ctrl+Z undoes the newest one.
 */

/** How long Undo is offered: long enough to see it, short enough that removal still feels done. */
export const UNDO_MS = 6_000;

type Pending = {
  id: string;
  /** The mutation that removes it, and its arguments, also sent on pagehide. */
  path: string;
  args: Record<string, unknown>;
  timer: number;
  undo?: () => void;
  failed?: (message: string) => void;
};

/** What is waiting to be removed, by id: entries leave on removal or Undo, so it never outgrows a few toasts. */
const pending = new Map<string, Pending>();
/** Sent to the server and not yet answered: still hidden, so the row does not flash back before the list refetches. */
const committing = new Set<string>();
let hiddenIds: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function changed() {
  hiddenIds = new Set([...pending.keys(), ...committing]);
  for (const listener of listeners) listener();
  if (pending.size) window.addEventListener("pagehide", flush);
  else window.removeEventListener("pagehide", flush);
}

/** The tab is going: what waits is removed now, with requests that outlive the page. */
function flush() {
  for (const item of pending.values()) {
    window.clearTimeout(item.timer);
    void fetch("/api/backend/call", {
      method: "POST", keepalive: true, credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: item.path, args: item.args }),
    }).catch(() => { /* the page is gone; the server either got it or the item stays, as if never removed */ });
  }
  pending.clear();
  changed();
}

/**
 * Remove something with Undo: it is hidden at once (lists read useRemoving), the toast says `message` with Undo,
 * and `path` runs after UNDO_MS. If the server refuses then, it comes back, with what went wrong.
 */
export function removeWithUndo(client: BackendClient, options: {
  id: string;
  path: string;
  args: Record<string, unknown>;
  message: string;
  /** After Undo, beyond showing it again: going back to it, say. */
  onUndo?: () => void;
  /** Refused by the server once the Undo ran out (still running, say); it is shown again either way. */
  onFailed?: (message: string) => void;
}) {
  const { id } = options;
  const existing = pending.get(id);
  if (existing) window.clearTimeout(existing.timer);
  const commit = () => {
    if (pending.get(id) !== item) return;
    pending.delete(id);
    committing.add(id);
    changed();
    toast.dismiss(`undo:${id}`);
    void client.mutation(options.path as never, options.args as never).then(() => { committing.delete(id); changed(); }, (cause: unknown) => {
      committing.delete(id);
      changed();
      const message = errorText(cause);
      toast.error(`Couldn't remove it: ${message}`);
      options.onFailed?.(message);
    });
  };
  const item: Pending = { id, path: options.path, args: options.args, timer: window.setTimeout(commit, UNDO_MS), undo: options.onUndo };
  pending.set(id, item);
  changed();
  toast(options.message, {
    id: `undo:${id}`,
    duration: UNDO_MS,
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
