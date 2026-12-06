/**
 * Once Chats is up and Perry online, what the owner is likely to open next is made ready in memory, quietly: the top
 * chats (chats/warm.ts), then what the other tabs and Settings open with (prefetch.ts). Nothing goes to disk.
 */
import { functionName } from "@/client/backend";
import { api } from "@/convex/_generated/api";
import { useWarmChats } from "~/chats/warm";
import { usePrefetch } from "./prefetch";

/** In the order the owner is likeliest to want them: the Board, the Library's files, Settings' chat days, the meetings. */
const AHEAD = [api.board.get, api.library.list, api.settle.getRetention, api.meetings.list].map((query) => functionName(query));

/** `listKnown`: the chat list has come (or a kept one shows), so what comes after the chats doesn't compete with it. */
export function useWarmUp(key: string, chats: ReadonlyArray<{ id: string; title: string }>, online: boolean, listKnown: boolean) {
  // After the chats, so a screen opened meanwhile waits behind as little as can be.
  const chatsReady = useWarmChats(key, chats, online);
  usePrefetch(AHEAD.map((name) => ({ name, args: { key } })), online && listKnown && chatsReady);
}
