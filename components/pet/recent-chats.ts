import { useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";

/**
 * The newest of the owner's chats, for the pet: its chat menu shows eight, and what is new or just replied is at
 * the top. Not every chat Perry has: his window stays open for days, and the whole list (1.3 MB at 5,000 chats)
 * was read again, and every row compared, on each change to any chat. The pet's chat and its panel ask with the
 * same arguments, so they share one subscription.
 */
const PET_CHATS = 30;

export function useRecentChats(key: string) {
  return useQuery(api.dashboard.listChatsPage, { key, cursor: null, numItems: PET_CHATS })?.page;
}
