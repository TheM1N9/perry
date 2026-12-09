/**
 * The chat list, a page at a time (listChatsPage, C7), each page a live query.
 * A page asks for what comes after the page before it as that page is now,
 * so a chat moving up never leaves a gap or shows twice between pages.
 * Each chat comes with its last message in a line (`preview`) for the row.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { functionName } from "@/client/backend";
import { useConvex } from "@/client/react";
import { listChatsPage, type ChatListItem, type ChatsPage } from "./contract";

const NAME = functionName(listChatsPage);
export const CHAT_PAGE = 30;

type Args = { key: string; cursor: string | null; numItems: number; search?: string; settled?: boolean; personal?: boolean; preview?: boolean };

/**
 * A Perry from before settled chats, or before previews, refuses the argument: the list then asks without it, as it
 * did before. What the paired Perry refused, replaced when another Perry is paired.
 */
const REFUSED = /Unexpected argument (settled|personal|preview)/;
let refused: { key: string; settled: boolean; personal: boolean; preview: boolean } = { key: "", settled: false, personal: false, preview: false };

/**
 * `settled`: only settled chats (true), only the rest (false), or all (unset, as while searching). `settledKnown`
 * says the list could keep them apart, which a Perry from before settling cannot. `personal`: only the owner's own
 * chats, without a schedule's (those are on the Board), when the paired Perry can leave them out.
 */
export function useChatPages(key: string, search: string, settled?: boolean, personal = false) {
  const client = useConvex();
  const known = refused.key === key ? refused : { key, settled: false, personal: false, preview: false };
  const legacy = known.settled;
  const filter = legacy ? undefined : settled;
  const own = personal && !known.personal;
  const preview = !known.preview;
  const scope = `${key}\n${search}\n${filter ?? ""}\n${own}\n${preview}`;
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
    const args: Args = { key, cursor, numItems: CHAT_PAGE, ...(search ? { search } : {}), ...(filter !== undefined ? { settled: filter } : {}), ...(own ? { personal: own } : {}), ...(preview ? { preview } : {}) };
    chain.push(args);
    const snapshot = client.snapshot(NAME, args);
    const old = snapshot.error ? REFUSED.exec(snapshot.error.message)?.[1] as "settled" | "personal" | "preview" | undefined : undefined;
    if (old && !known[old]) { refused = { ...known, [old]: true }; queueMicrotask(changed); break; }
    if (snapshot.error) { error = snapshot.error; break; }
    if (!snapshot.loaded) break;
    const page = snapshot.value as ChatsPage;
    loaded.push(page);
    if (page.isDone) break;
    cursor = page.continueCursor;
  }

  // One subscription per page in the chain; a page whose cursor moved is asked again.
  const chainKey = JSON.stringify(chain);
  useEffect(() => {
    const stops = (JSON.parse(chainKey) as Args[]).map((args) => client.subscribe(NAME, args, changed));
    return () => { for (const stop of stops) stop(); };
  }, [client, chainKey, changed]);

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

  return { settledKnown: !legacy, chats, loadingFirst: chats.length === 0 && loaded.length === 0 && !error, loadingMore: !complete && loaded.length > 0, done, error, loadMore };
}
