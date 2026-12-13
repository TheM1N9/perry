/**
 * The chat list, a page at a time (listChatsPage, C7), each page a live query.
 * A page asks for what comes after the page before it as that page is now,
 * so a chat moving up never leaves a gap or shows twice between pages.
 * Each chat comes with its last message in a line (`preview`) for the row.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { functionName } from "@/client/backend";
import { useConvex } from "@/client/react";
import type { Id } from "@/convex/_generated/dataModel";
import { listChatsPage, type ChatListItem, type ChatsPage } from "./contract";

const NAME = functionName(listChatsPage);
export const CHAT_PAGE = 30;

type Args = { key: string; cursor: string | null; numItems: number; search?: string; settled?: boolean; personal?: boolean; preview?: boolean; projectId?: Id<"projects"> | null };

/**
 * A Perry from before settled chats, previews or one project's chats refuses the argument: the list then asks without it, as it
 * did before. What the paired Perry refused, replaced when another Perry is paired.
 */
const REFUSED = /Unexpected argument (settled|personal|preview|projectId)/;
type Known = { key: string; settled: boolean; personal: boolean; preview: boolean; projectId: boolean };
const NONE = { settled: false, personal: false, preview: false, projectId: false };
let refused: Known = { key: "", ...NONE };
/** Whether the paired Perry has settling, as far as its chat list has said. */
export const canSettle = (key: string) => refused.key !== key || !refused.settled;

/**
 * `settled`: only settled chats (true), only the rest (false), or all (unset, as while searching). `settledKnown`
 * says the list could keep them apart, which a Perry from before settling cannot. `personal`: only the owner's own
 * chats, without a schedule's (those are on the Board), when the paired Perry can leave them out. `project`: only that
 * project's chats; `projectsKnown` says the paired Perry can give them.
 */
export function useChatPages(key: string, search: string, settled?: boolean, personal = false, project: Id<"projects"> | null = null) {
  const client = useConvex();
  const known = refused.key === key ? refused : { key, ...NONE };
  const legacy = known.settled;
  const filter = legacy ? undefined : settled;
  const own = personal && !known.personal;
  // Search rows show the matching snippet instead of the last message. Skip its history scan.
  const preview = !search && !known.preview;
  const projectsKnown = !known.projectId;
  const inProject = projectsKnown ? project : null;
  // Every chat of this list, whatever the search or project.
  const base = `${key}\n${settled ?? ""}\n${own}`;
  const scope = `${base}\n${search}\n${filter ?? ""}\n${preview}\n${inProject ?? ""}`;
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
    const args: Args = { key, cursor, numItems: CHAT_PAGE, ...(search ? { search } : {}), ...(filter !== undefined ? { settled: filter } : {}), ...(own ? { personal: own } : {}), ...(preview ? { preview } : {}), ...(projectsKnown ? { projectId: inProject } : {}) };
    chain.push(args);
    const snapshot = client.snapshot(NAME, args);
    const old = snapshot.error ? REFUSED.exec(snapshot.error.message)?.[1] as keyof typeof NONE | undefined : undefined;
    if (old && !known[old]) { refused = { ...known, [old]: true }; queueMicrotask(changed); break; }
    if (snapshot.error) { error = snapshot.error; break; }
    if (!snapshot.loaded) break;
    const page = snapshot.value as ChatsPage;
    loaded.push(page);
    if (page.isDone) break;
    cursor = page.continueCursor;
  }

  // Re-subscribing to a page triggers a refresh. Keep the unchanged pages live when a scroll
  // adds one, and let go of just the pages whose cursors or filters changed.
  const watching = useRef(new Map<string, () => void>());
  const chainKey = chain.map((args) => JSON.stringify(args)).join("\n");
  useEffect(() => {
    const stops = watching.current;
    return () => { for (const stop of stops.values()) stop(); stops.clear(); };
  }, [client]);
  useEffect(() => {
    const stops = watching.current;
    const pages = new Set(chainKey.split("\n"));
    for (const [page, stop] of stops) {
      if (pages.has(page)) continue;
      stop();
      stops.delete(page);
    }
    for (const page of pages) {
      if (!stops.has(page)) stops.set(page, client.subscribe(NAME, JSON.parse(page), changed));
    }
  }, [client, chainKey, changed]);

  // While a page is asked again, what it showed stays rather than blinking out.
  const shown = useRef<{ scope: string; chats: ChatListItem[] }>({ scope, chats: [] });
  const fresh = loaded.flatMap((page) => page.page);
  const complete = loaded.length === chain.length;
  // One project's chats before Perry has sent them, or all of them again after: from the whole list as it last showed.
  // Not once the vault has changed since: what it hides now may be in its previews.
  const whole = useRef<{ base: string; generation: number; chats: ChatListItem[] }>({ base, generation: 0, chats: [] });
  const every = whole.current.base === base && whole.current.generation === client.unshownGeneration && !search ? whole.current.chats : [];
  const previous = shown.current.scope === scope ? shown.current.chats : inProject ? every.filter((chat) => chat.projectId === inProject) : every;
  const merged = complete || previous.length <= fresh.length ? fresh : [...fresh, ...previous.slice(fresh.length)];
  const seen = new Set<string>();
  const chats = merged.filter((chat) => !seen.has(chat.id) && Boolean(seen.add(chat.id)));
  if (loaded.length) shown.current = { scope, chats };
  // Only Perry's own pages, all of them since the vault last changed: never the rows kept from before while one is asked again.
  if (complete && loaded.length && !search && !inProject && !chain.some((args) => client.isOutlived(NAME, args))) whole.current = { base, generation: client.unshownGeneration, chats };

  const done = Boolean(complete && loaded.at(-1)?.isDone);
  const loadMore = useCallback(() => {
    if (complete && !done) setWanted({ scope, pages: pages + 1 });
  }, [complete, done, scope, pages]);

  return { settledKnown: !legacy, projectsKnown, chats, loadingFirst: chats.length === 0 && loaded.length === 0 && !error, loadingMore: !complete && loaded.length > 0, done, error, loadMore };
}
