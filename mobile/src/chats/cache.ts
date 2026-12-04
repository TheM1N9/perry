/**
 * The chat list as last seen, kept on the phone, so a cold start with no
 * connection still shows it, read only (E49). Titles and times only, for the
 * server it came from.
 */
import { File, Paths } from "expo-file-system";
import type { CachedChat } from "./cache.shared";

export type { CachedChat };

const file = () => new File(Paths.document, "perry-chats.json");

export async function readCachedChats(serverId: string): Promise<CachedChat[] | null> {
  try {
    const saved = JSON.parse(await file().text()) as { serverId?: string; chats?: CachedChat[] };
    return saved.serverId === serverId && Array.isArray(saved.chats) ? saved.chats : null;
  } catch {
    return null;
  }
}

export async function writeCachedChats(serverId: string, chats: CachedChat[]) {
  try {
    const target = file();
    if (!target.exists) target.create();
    target.write(JSON.stringify({ serverId, chats }));
  } catch {
    // Without a saved copy a cold start offline shows nothing, as before.
  }
}

export async function clearCachedChats() {
  try { const target = file(); if (target.exists) target.delete(); } catch { /* Nothing saved, or already gone: either way no chat list is kept. */ }
}
