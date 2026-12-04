/**
 * The chat list, a page at a time (listChatsPage, C7), each page a live query.
 * A page asks for what comes after the page before it as that page is now,
 * so a chat moving up never leaves a gap or shows twice between pages.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { functionName } from "@/client/backend";
import { useConvex } from "@/client/react";
import { listChatsPage, type ChatListItem, type ChatsPage } from "./contract";

const NAME = functionName(listChatsPage);
export const CHAT_PAGE = 30;

type Args = { key: string; cursor: string | null; numItems: number; search?: string };

export function useChatPages(key: string, search: string) {
  const client = useConvex();
  const scope = `${key}\n${search}`;
  const [wanted, setWanted] = useState({ scope, pages: 1 });
  const pages = wanted.scope === scope ? wanted.pages : 1;

  // Re-render when any page this list reads changes.
  const version = useRef(0);
  const listeners = useRef(new Set<() => void>());
  const subscribe = useCallback((listener: () => void) => { listeners.current.add(listener); return () => { listeners.current.delete(listener); }; }, []);
  const changed = useCallback(() => { version.current += 1; for (const listener of listeners.current) listener(); }, []);
  useSyncExternalStore(subscribe, () => version.current, () => version.current);

  // The pages as they are now: each one's cursor is the page before it's end.
  const chain: Args[] = [];
  const loaded: ChatsPage[] = [];
  let error: Error | undefined;
  for (let index = 0, cursor: string | null = null; index < pages; index++) {
    const args: Args = { key, cursor, numItems: CHAT_PAGE, ...(search ? { search } : {}) };
    chain.push(args);
    const snapshot = client.snapshot(NAME, args);
    if (snapshot.error) { error = snapshot.error; break; }
    if (!snapshot.loaded) break;
    const page = snapshot.value as ChatsPage;
    loaded.push(page);
    if (page.isDone) break;
    cursor = page.continueCursor;
  }

  // One subscription per page in the chain; a page whose cursor moved is asked again. Pages already followed
  // stay followed as the chain grows: dropping and taking them again would ask every loaded page once more.
  const chainKey = JSON.stringify(chain);
  const following = useRef(new Map<string, () => void>());
  useEffect(() => {
    const wanted = new Map((JSON.parse(chainKey) as Args[]).map((args) => [JSON.stringify(args), args]));
    for (const [id, stop] of following.current) if (!wanted.has(id)) { stop(); following.current.delete(id); }
    for (const [id, args] of wanted) if (!following.current.has(id)) following.current.set(id, client.subscribe(NAME, args, changed));
  }, [client, chainKey, changed]);
  useEffect(() => () => {
    for (const stop of following.current.values()) stop();
    following.current.clear();
  }, [client]);

  // While a page is asked again, what it showed stays rather than blinking out.
  const shown = useRef<{ scope: string; chats: ChatListItem[] }>({ scope, chats: [] });
  const fresh = loaded.flatMap((page) => page.page);
  const complete = loaded.length === chain.length;
  const previous = shown.current.scope === scope ? shown.current.chats : [];
  const merged = complete || previous.length <= fresh.length ? fresh : [...fresh, ...previous.slice(fresh.length)];
  const seen = new Set<string>();
  const chats = merged.filter((chat) => !seen.has(chat.id) && Boolean(seen.add(chat.id)));
  if (loaded.length) shown.current = { scope, chats };

  const done = Boolean(complete && loaded.at(-1)?.isDone);
  const loadMore = useCallback(() => {
    if (complete && !done) setWanted({ scope, pages: pages + 1 });
  }, [complete, done, scope, pages]);

  return { chats, loadingFirst: chats.length === 0 && loaded.length === 0 && !error, loadingMore: !complete && loaded.length > 0, done, error, loadMore };
}
