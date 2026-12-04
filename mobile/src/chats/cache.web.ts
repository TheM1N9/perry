/** cache.ts for checking the app in a browser. */
import type { CachedChat } from "./cache.shared";

export type { CachedChat };

const NAME = "perry.chats";

export async function readCachedChats(serverId: string): Promise<CachedChat[] | null> {
  try {
    const saved = JSON.parse(globalThis.localStorage.getItem(NAME) ?? "null") as { serverId?: string; chats?: CachedChat[] } | null;
    return saved?.serverId === serverId && Array.isArray(saved.chats) ? saved.chats : null;
  } catch {
    return null;
  }
}

export async function writeCachedChats(serverId: string, chats: CachedChat[]) {
  try { globalThis.localStorage.setItem(NAME, JSON.stringify({ serverId, chats })); } catch { /* Storage full or blocked: a cold start offline shows nothing, as before. */ }
}

export async function clearCachedChats() {
  try { globalThis.localStorage.removeItem(NAME); } catch { /* Storage blocked: there is nothing it could have kept. */ }
}
