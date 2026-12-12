/**
 * The chat list as last seen, kept on the phone, so a cold start paints it at
 * once and one with no connection still shows it, read only (E49). Titles,
 * times, kinds, projects, engines and New reply, for the server it came from: never a message's
 * words, which Perry's vault can redact after the phone kept them.
 */
import type { EngineKind } from "@/convex/lib/engines";
import { clearRecentChats, publishRecentChats } from "~/intents/shortcuts";
import { clearKept, readKept, readKeptNow, writeKept } from "./kept";

/** A chat as the offline list keeps it. */
export type CachedChat = { id: string; title: string; lastMessageAt: number; label?: string; unseen?: boolean; projectId?: string; engine?: EngineKind };

/** Only the fields above: an earlier build kept each chat's last message too. */
const rowOf = ({ id, title, lastMessageAt, label, unseen, projectId, engine }: CachedChat): CachedChat =>
  ({ id, title, lastMessageAt, ...(label ? { label } : {}), ...(unseen ? { unseen: true } : {}), ...(projectId ? { projectId } : {}), ...(engine ? { engine } : {}) });

/** Writes so far, so a read's rewrite never lands over a list written while it read. */
let writes = 0;

export async function readCachedChats(serverId: string): Promise<CachedChat[] | null> {
  const before = writes;
  const saved = await readKept<{ serverId?: string; chats?: CachedChat[] }>("chats");
  if (!saved || !Array.isArray(saved.chats)) return null;
  const chats = saved.chats.map(rowOf);
  // A copy an earlier build saved with messages in it is saved again without them, whichever Perry it came from.
  if (writes === before && saved.chats.some((chat) => "preview" in chat)) writeKept("chats", { serverId: saved.serverId, chats });
  return saved.serverId === serverId ? chats : null;
}

/** The same, at once, for the first frame of a cold start: the list is small (30 rows, no message words). */
export function readCachedChatsNow(serverId: string): CachedChat[] | null {
  const saved = readKeptNow<{ serverId?: string; chats?: CachedChat[] }>("chats");
  if (!saved || !Array.isArray(saved.chats)) return null;
  const chats = saved.chats.map(rowOf);
  if (saved.chats.some((chat) => "preview" in chat)) { writes++; writeKept("chats", { serverId: saved.serverId, chats }); }
  return saved.serverId === serverId ? chats : null;
}

/** One chat of that list, for its screen before Perry has answered. */
export function cachedChat(serverId: string, id: string): CachedChat | undefined {
  const saved = readKeptNow<{ serverId?: string; chats?: CachedChat[] }>("chats");
  const chat = saved?.serverId === serverId && Array.isArray(saved.chats) ? saved.chats.find((item) => item.id === id) : undefined;
  return chat && rowOf(chat);
}

export async function writeCachedChats(serverId: string, chats: CachedChat[]) {
  writes++;
  writeKept("chats", { serverId, chats: chats.map(rowOf) });
  // Android's launcher long-press list (the newest three, when they change).
  publishRecentChats(chats);
}

export async function clearCachedChats() {
  clearKept("chats");
  clearRecentChats();
}
