/**
 * Chats kept ready in memory, so opening one shows its conversation at once: the top few of the Chats list once it
 * is known, and the chats opened last. Each is held as the reads its screen makes (the chat, its newest page of
 * messages, its replies' work), kept current by Perry's change stream, a moment after what is on screen, so a message
 * Perry's vault redacts goes from here too, at once (client/backend.ts, refresh). Never written to disk.
 */
import { useEffect, useState } from "react";
import { functionName, type BackendClient } from "@/client/backend";
import { CHAT_PAGE_SIZE } from "@/client/recent-chat";
import { useConvex } from "@/client/react";
import { api } from "@/convex/_generated/api";

/** Chats held at most, the least recently opened or listed let go first. */
const HELD = 5;
/** How many from the top of the list are made ready. */
const TOP = 3;
/** One chat is made ready at a time, so what the owner opens meanwhile isn't queued behind them; a slow one is let go of after this. */
const READY_WAIT_MS = 5_000;
/** Titles remembered for headers, while the chat's own read comes. */
const TITLES = 200;

const CHAT = functionName(api.dashboard.getChat);
const MESSAGES = functionName(api.dashboard.getChatMessages);
const RUNS = functionName(api.dashboard.getChatRuns);

/** The first page as the chat screen asks for it (usePaginatedQuery's arguments, in the same order). */
export const firstPage = (key: string, id: string) => ({ key, id, paginationOpts: { numItems: CHAT_PAGE_SIZE, cursor: null } });

/** `generation`: the client's unshown generation the titles were remembered in (client/backend.ts). */
type Warm = { held: Map<string, () => void>; titles: Map<string, string>; generation: number };
/** Per client: a new pairing or address starts with nothing, and a closed client's go with it. */
const warmth = new WeakMap<BackendClient, Warm>();
const warmOf = (client: BackendClient) => {
  let warm = warmth.get(client);
  if (!warm) warmth.set(client, warm = { held: new Map(), titles: new Map(), generation: client.unshownGeneration });
  return warm;
};

/**
 * The titles remembered, emptied once the client has let go of what no screen shows since (a vault change, a lock, the
 * change stream back after missing changes): a title may hold words the vault now hides; the list read again brings
 * them back.
 */
const titlesOf = (client: BackendClient) => {
  const warm = warmOf(client);
  if (warm.generation !== client.unshownGeneration) {
    warm.titles.clear();
    warm.generation = client.unshownGeneration;
  }
  return warm.titles;
};

/** Keep this chat's reads live (it becomes the most recent); the oldest beyond HELD is let go. */
export function holdChat(client: BackendClient, key: string, id: string) {
  const { held } = warmOf(client);
  const stop = held.get(id);
  if (stop) {
    held.delete(id);
    held.set(id, stop);
    return;
  }
  // Kept in the background: a change asks them again after what is on screen (client/backend.ts).
  const background = { background: true };
  // A chat deleted (here or elsewhere), or one whose read failed, is let go of: held, its reads would only fail again
  // on every change, and opening it would show the kept failure instead of asking.
  const gone = () => {
    const chat = client.snapshot(CHAT, { key, id });
    const page = client.snapshot(MESSAGES, firstPage(key, id));
    const runs = client.snapshot(RUNS, { key, id });
    if ((chat.loaded && (chat.value === null || chat.error)) || (page.loaded && page.error) || (runs.loaded && runs.error)) releaseChat(client, id);
  };
  const stops = [
    client.subscribe(CHAT, { key, id }, gone, background),
    client.subscribe(MESSAGES, firstPage(key, id), gone, background),
    client.subscribe(RUNS, { key, id }, gone, background),
  ];
  held.set(id, () => { for (const each of stops) each(); });
  for (const [oldest, release] of held) {
    if (held.size <= HELD) break;
    held.delete(oldest);
    release();
  }
}

/** Remember chat titles from a list, for a chat's header before its own read has come. */
export function rememberTitles(client: BackendClient, chats: ReadonlyArray<{ id: string; title: string }>) {
  const titles = titlesOf(client);
  for (const { id, title } of chats) {
    titles.delete(id);
    titles.set(id, title);
  }
  for (const oldest of titles.keys()) {
    if (titles.size <= TITLES) break;
    titles.delete(oldest);
  }
}

export const knownTitle = (client: BackendClient, id: string) => warmth.has(client) ? titlesOf(client).get(id) : undefined;

/** Let go of a chat held here: it is gone (deleted), and its reads would only fail again on every change. */
export function releaseChat(client: BackendClient, id: string) {
  const held = warmth.get(client)?.held;
  const release = held?.get(id);
  if (!release) return;
  held!.delete(id);
  release();
}

/**
 * Once the list is known and Perry is online, its top few chats are made ready, one after another, quietly. Their
 * titles are remembered for the header. True once they are ready (at once with none to make ready), so what comes
 * next waits for them.
 */
export function useWarmChats(key: string, chats: ReadonlyArray<{ id: string; title: string }>, online: boolean): boolean {
  const client = useConvex();
  const top = chats.slice(0, TOP).map((chat) => chat.id).join("\n");
  const titled = JSON.stringify(chats.slice(0, 50).map(({ id, title }) => [id, title]));
  // Again when Perry is back: the titles kept went if the client let go of what no screen shows meanwhile.
  useEffect(() => {
    rememberTitles(client, (JSON.parse(titled) as [string, string][]).map(([id, title]) => ({ id, title })));
  }, [client, titled, online]);
  const [readyFor, setReadyFor] = useState<string | null>(null);
  const run = `${key}\n${top}`;
  useEffect(() => {
    if (!online || !top) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unlisten = () => {};
    const ids = top.split("\n");
    const queue = [...ids];
    const next = () => {
      unlisten();
      clearTimeout(timer);
      if (cancelled) return;
      const id = queue.shift();
      // The top chat first, and in the end the most recently held, so it is the last let go.
      if (id === undefined) { for (const each of [...ids].reverse()) holdChat(client, key, each); setReadyFor(run); return; }
      holdChat(client, key, id);
      const args = firstPage(key, id);
      const ready = () => client.snapshot(MESSAGES, args).loaded;
      if (ready()) return next();
      // Watched with a listener of its own, let go of once ready: holdChat keeps the reads.
      const stop = client.subscribe(MESSAGES, args, () => { if (ready()) next(); }, { background: true });
      unlisten = () => { unlisten = () => {}; stop(); };
      timer = setTimeout(next, READY_WAIT_MS);
    };
    next();
    return () => { cancelled = true; clearTimeout(timer); unlisten(); };
  }, [client, key, top, online, run]);
  return !top || readyFor === run;
}
