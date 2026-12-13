/**
 * How many chats have a reply the owner has not seen, for the Chats tab's badge (E25): a reply that finished
 * while the app was closed, or while another chat was open. It reads the newest chats the Chats list shows, the
 * owner's own (`personal`, as the list asks): a schedule's chats are on the Board, so their replies don't count here.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { functionName } from "@/client/backend";
import { useConvex } from "@/client/react";
import { listChatsPage, type ChatsPage } from "./contract";
import { CHAT_PAGE } from "./pages";

const NAME = functionName(listChatsPage);
/** A Perry from before `personal` refuses it: the badge then counts every chat, as it did before. */
const REFUSED = /Unexpected argument personal/;
/** The paired Perry that refused it, replaced when another is paired, so the refused page isn't asked again. */
let refusedKey: string | null = null;

/** A page of the list, live; nothing for no arguments. */
function usePage(key: string, personal: boolean, wanted: boolean): { page?: ChatsPage; error?: Error } {
  const client = useConvex();
  const args = useCallback(() => ({ key, cursor: null, numItems: CHAT_PAGE, ...(personal ? { personal } : {}) }), [key, personal]);
  const subscribe = useCallback((notify: () => void) => wanted ? client.subscribe(NAME, args(), notify) : () => {}, [client, args, wanted]);
  const snapshot = () => wanted ? client.snapshot(NAME, args()) : undefined;
  useSyncExternalStore(subscribe, () => { const state = snapshot(); return state?.error ? `e:${state.error.message}` : state?.value; });
  const state = snapshot();
  return { page: state?.value as ChatsPage | undefined, error: state?.error };
}

/** The badge and New chat both need this page, without previews or a settled filter. */
export function usePersonalChats(key: string): ChatsPage | undefined {
  const [refusedFor, setRefusedFor] = useState(refusedKey);
  const known = refusedFor === key;
  const own = usePage(key, true, !known);
  const refusedNow = !known && Boolean(own.error && REFUSED.test(own.error.message));
  // Remembered after the render, and the refused page then let go.
  useEffect(() => {
    if (!refusedNow) return;
    refusedKey = key;
    setRefusedFor(key);
  }, [refusedNow, key]);
  const refused = known || refusedNow;
  const all = usePage(key, false, refused);
  const state = refused ? all : own;
  return state.error ? undefined : state.page;
}

export function useUnseenBadge(key: string): string | undefined {
  const page = usePersonalChats(key);
  const count = page?.page.filter((chat) => chat.unseen).length ?? 0;
  return count === 0 ? undefined : count > 9 ? "9+" : String(count);
}
