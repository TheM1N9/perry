/**
 * The chat list as last seen, kept on the phone, so a cold start paints it at
 * once and one with no connection still shows it, read only (E49). Titles,
 * times and each chat's last message in a line, for the server it came from.
 */
import { clearKept, readKept, writeKept } from "./kept";

/** A chat as the offline list keeps it. */
export type CachedChat = { id: string; title: string; lastMessageAt: number; label?: string; unseen?: boolean; preview?: string };

export async function readCachedChats(serverId: string): Promise<CachedChat[] | null> {
  const saved = await readKept<{ serverId?: string; chats?: CachedChat[] }>("chats");
  return saved?.serverId === serverId && Array.isArray(saved.chats) ? saved.chats : null;
}

export async function writeCachedChats(serverId: string, chats: CachedChat[]) {
  writeKept("chats", { serverId, chats });
}

export async function clearCachedChats() {
  clearKept("chats");
}
