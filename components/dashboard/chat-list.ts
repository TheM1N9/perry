"use client";

import { useCallback, useRef, useSyncExternalStore } from "react";
import { useConvex } from "@/client/react";
import type { BackendClient } from "@/client/backend";
import type { ChatSummary } from "@/convex/dashboard";
import { useDashboardKey } from "@/lib/session";

/*
 * The chat list, read by the sidebar, the open chat, the announcer and the palette from one live query
 * (dashboard:listChats), each taking only what it shows. A change to one chat re-renders only what shows that
 * chat: every refetch brings new objects, so a row that did not change keeps the object it had (its identity),
 * and a reader whose pick comes out the same is not told at all.
 */

const NAME = "dashboard:listChats";

/** Two rows that say the same. `agent` and `contact` are small objects, compared by what they hold. */
function sameChat(a: ChatSummary, b: ChatSummary): boolean {
  if (a === b) return true;
  const keys = Object.keys(a) as Array<keyof ChatSummary>;
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    const x = a[key], y = b[key];
    if (Object.is(x, y)) continue;
    if (typeof x !== "object" || typeof y !== "object" || x === null || y === null || JSON.stringify(x) !== JSON.stringify(y)) return false;
  }
  return true;
}

type Shared = { raw: unknown; list: ChatSummary[]; byId: Map<string, ChatSummary> };
/** Per client, the last list the server gave and its shared rows; replaced whole each time, so nothing piles up. */
const shared = new WeakMap<BackendClient, Shared>();

/** The rows of `raw`, each the object it was last time when it says the same, and the same array when all do. */
function share(client: BackendClient, raw: ChatSummary[]): Shared {
  const last = shared.get(client);
  if (last?.raw === raw) return last;
  let same = Boolean(last) && last!.list.length === raw.length;
  const byId = new Map<string, ChatSummary>();
  const list = raw.map((chat, index) => {
    const before = last?.byId.get(chat.id);
    const kept = before && sameChat(before, chat) ? before : chat;
    if (same && last!.list[index] !== kept) same = false;
    byId.set(chat.id, kept);
    return kept;
  });
  const next = { raw, list: same ? last!.list : list, byId };
  shared.set(client, next);
  return next;
}

/**
 * What `select` picks from the chat list (undefined while it loads), re-rendering only when that changes by
 * `equal` (identity unless given). `select` may change between renders; the pick follows it.
 */
export function useChatList<T>(select: (chats: ChatSummary[] | undefined) => T, equal: (a: T, b: T) => boolean = Object.is): T {
  const client = useConvex();
  const key = useDashboardKey();
  const args = { key };
  const argsKey = JSON.stringify(args);
  const subscribe = useCallback((notify: () => void) => client.subscribe(NAME, JSON.parse(argsKey), notify), [client, argsKey]);
  const pick = useRef<{ raw: unknown; select: typeof select; value: T } | null>(null);
  const read = () => {
    const state = client.snapshot(NAME, JSON.parse(argsKey));
    if (state.error) throw state.error;
    const raw = state.loaded ? state.value as ChatSummary[] : undefined;
    const last = pick.current;
    if (last && last.raw === raw && last.select === select) return last.value;
    const value = select(raw ? share(client, raw).list : undefined);
    const kept = last && equal(last.value, value) ? last.value : value;
    pick.current = { raw, select, value: kept };
    return kept;
  };
  return useSyncExternalStore(subscribe, read, read);
}

const all = (chats: ChatSummary[] | undefined) => chats;
/** Every chat, the array and each row keeping their identity while they say the same. */
export const useChats = () => useChatList(all);

/** One chat's row, re-rendering only when that row changes; null once the list has loaded without it. */
export function useChatSummary(id: string | null | undefined): ChatSummary | null | undefined {
  const select = useCallback((chats: ChatSummary[] | undefined) => chats === undefined ? undefined : id ? chats.find((chat) => chat.id === id) ?? null : null, [id]);
  return useChatList(select);
}
