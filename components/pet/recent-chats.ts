import { useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";

/**
 * The newest of the owner's chats, schedules' included, for the pet to say what is new in them: what is new or
 * just replied is at the top. Not every chat Perry has: his window stays open for days, and the whole list (1.3 MB
 * at 5,000 chats) was read again, and every row compared, on each change to any chat.
 */
const PET_CHATS = 30;

export function useRecentChats(key: string) {
  return useQuery(api.dashboard.listChatsPage, { key, cursor: null, numItems: PET_CHATS })?.page;
}

/** The pet's chat menu: the owner's own newest chats, a schedule's left out before the page is cut (else a busy schedule could fill it). */
const MENU_CHATS = 8;

export function useYourChats(key: string) {
  return useQuery(api.dashboard.listChatsPage, { key, cursor: null, numItems: MENU_CHATS, personal: true })?.page;
}
