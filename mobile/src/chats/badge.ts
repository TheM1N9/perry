/**
 * How many chats have a reply the owner has not seen, for the Chats tab's badge (E25): a reply that finished
 * while the app was closed, or while another chat was open. It reads the chat list's first page, the same
 * query the list itself keeps (pages.ts), so it costs no extra call.
 */
import { useCallback, useSyncExternalStore } from "react";
import { functionName } from "@/client/backend";
import { useConvex } from "@/client/react";
import { listChatsPage, type ChatsPage } from "./contract";
import { CHAT_PAGE } from "./pages";

const NAME = functionName(listChatsPage);

export function useUnseenBadge(key: string): string | undefined {
  const client = useConvex();
  // The same arguments, in the same order, as the list's first page: one subscription for both.
  const args = useCallback(() => ({ key, cursor: null, numItems: CHAT_PAGE }), [key]);
  const subscribe = useCallback((notify: () => void) => client.subscribe(NAME, args(), notify), [client, args]);
  // An error leaves no badge rather than taking the tabs down: the list itself says what went wrong.
  const page = useSyncExternalStore(subscribe, () => client.snapshot(NAME, args()).value as ChatsPage | undefined);
  const count = page?.page.filter((chat) => chat.unseen).length ?? 0;
  return count === 0 ? undefined : count > 9 ? "9+" : String(count);
}
