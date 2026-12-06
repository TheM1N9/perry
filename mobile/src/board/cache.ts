/**
 * The Board as last seen, kept on the phone, so it paints at once and a cold start without a connection still shows
 * it, read only, as the chat list does (src/chats/cache.ts). Kept for the server it came from, and only the lanes.
 */
import { clearKept, readKept, writeKept } from "~/chats/kept";
import type { Lanes } from "./lanes";

const NAME = "board";

export async function readCachedBoard(serverId: string): Promise<Lanes | null> {
  const saved = await readKept<{ serverId?: string; lanes?: Lanes }>(NAME);
  const lanes = saved?.serverId === serverId ? saved.lanes : undefined;
  return lanes && Array.isArray(lanes.needs) && Array.isArray(lanes.working) && Array.isArray(lanes.next) && Array.isArray(lanes.done) && Array.isArray(lanes.failed) ? lanes : null;
}

export function writeCachedBoard(serverId: string, lanes: Lanes) {
  writeKept(NAME, { serverId, lanes });
}

export function clearCachedBoard() {
  clearKept(NAME);
}
